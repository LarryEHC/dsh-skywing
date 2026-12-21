import { randomUUID } from 'node:crypto';

const endpoint = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

// Adapt Gemini's bidirectional stream to the same event boundary as the desktop dispatcher.
export async function connectGemini(connect, config, key, handlers = {}) {
  const calls = new Map(), queue = [];
  // Gemini has activityEnd but no equivalent of DashScope clear. Keep hold
  // audio local until release, so cancelling a hold never dispatches a turn.
  const hold = config.inputMode === 'hold';
  let buffered = [], bytes = 0;
  let ready = false, socket, transcript = '', responseId;
  const emit = (type, fields = {}) => handlers.message?.(JSON.stringify({ type, ...fields }));
  function message(data) {
    const packet = JSON.parse(data);
    if (packet.error) {
      const error = typeof packet.error === 'object' ? { message: String(packet.error.message ?? packet.error.status ?? '') } : { message: String(packet.error) };
      return emit('error', { error });
    }
    if (packet.setupComplete) {
      ready = true;
      for (const entry of queue.splice(0)) socket.send(entry);
    }
    const content = packet.serverContent;
    if (content?.interrupted) {
      emit('input_audio_buffer.speech_started');
      // Gemini ends an interrupted turn without turnComplete. Close it here, or the open
      // response would gate queued background results until the next model turn.
      if (responseId) {
        emit('response.done', { response: { id: responseId, status: 'cancelled' } });
        responseId = undefined;
      }
    }
    if (content?.inputTranscription) {
      const delta = content.inputTranscription.text || '';
      if (!transcript && !content.interrupted) emit('input_audio_buffer.speech_started');
      transcript += delta;
      emit('conversation.item.input_audio_transcription.delta', { delta });
    }
    if (!responseId && (content?.modelTurn || content?.outputTranscription)) {
      responseId = randomUUID();
      emit('response.created', { response: { id: responseId } });
    }
    if (transcript && (content?.inputTranscription?.finished || content?.turnComplete || content?.modelTurn)) {
      emit('conversation.item.input_audio_transcription.completed', { transcript });
      transcript = '';
    }
    if (content?.outputTranscription) emit('response.audio_transcript.delta', { response_id: responseId, delta: content.outputTranscription.text });
    for (const part of content?.modelTurn?.parts ?? []) {
      if (config.speechOutputMode === 'realtime' && part.inlineData?.data) emit('response.audio.delta', { response_id: responseId, delta: part.inlineData.data });
      if (part.text && !part.thought) emit('response.text.delta', { response_id: responseId, delta: part.text });
    }
    if (content?.turnComplete) {
      emit('response.done', { response: { id: responseId } });
      responseId = undefined;
    }
    // A tool call ends the user's turn. Gemini can send it before any modelTurn or
    // turnComplete, so close the transcript first: the dispatcher then sees the new user
    // turn (or a stop command) ahead of the call instead of rejecting it as stale.
    if (transcript && packet.toolCall?.functionCalls?.length) {
      emit('conversation.item.input_audio_transcription.completed', { transcript });
      transcript = '';
    }
    for (const call of packet.toolCall?.functionCalls ?? []) {
      if (!['direct_subbrain', 'realtime_butler', 'vision_stream'].includes(config.routeMode)) continue;
      const id = call.id || randomUUID();
      calls.set(id, call);
      emit('response.function_call_arguments.done', { name: call.name, call_id: id, arguments: JSON.stringify(call.args ?? {}) });
    }
    for (const id of packet.toolCallCancellation?.ids ?? []) {
      if (calls.delete(id)) emit('cancel_tool', { call_id: id });
    }
  }
  socket = await connect(endpoint, key, { ...handlers, message, google: true, proxy: config.proxyUrl });
  function schema({ type, items, ...rest }) {
    return { ...rest, type: type.toUpperCase(), ...(items && { items: schema(items) }) };
  }
  function send(packet) {
    if (ready) return socket.send(packet);
    if (queue.length >= 64) throw new Error('Gemini setup timed out');
    queue.push(packet);
  }
  return {
    close: () => socket.close(),
    send({ type, session, item, audio, image }) {
      if (type === 'session.update') {
        const functionDeclarations = session.tools.map(({ name, description, parameters }) => ({ name, description,
          ...(Object.keys(parameters.properties).length && { parameters: { type: 'OBJECT', required: parameters.required,
            properties: Object.fromEntries(Object.entries(parameters.properties).map(([key, value]) => [key, schema(value)])) } }) }));
        socket.send({ setup: {
          model: `models/${config.model.replace(/^models\//, '')}`,
          realtimeInputConfig: {
            automaticActivityDetection: hold ? { disabled: true } : { silenceDurationMs: config.silenceMs },
            activityHandling: config.bargeInMode === 'manual' ? 'NO_INTERRUPTION' : 'START_OF_ACTIVITY_INTERRUPTS',
          },
          generationConfig: { responseModalities: config.speechOutputMode === 'realtime' ? ['AUDIO'] : ['TEXT'] },
          inputAudioTranscription: {}, ...(config.speechOutputMode === 'realtime' && { outputAudioTranscription: {} }),
          systemInstruction: { parts: [{ text: session.instructions }] }, tools: functionDeclarations.length ? [{ functionDeclarations }] : [],
        } });
      } else if (type === 'input_image_buffer.append' && image) {
        send({ realtimeInput: { video: { mimeType: 'image/jpeg', data: image } } });
      } else if (type === 'input_audio_buffer.append') {
        const packet = { realtimeInput: { audio: { mimeType: 'audio/pcm;rate=16000', data: audio } } };
        if (!hold) send(packet);
        else {
          bytes += audio.length;
          if (bytes > 16_000_000) throw new Error('Request too large');
          buffered.push(packet);
        }
      } else if (type === 'input_audio_buffer.clear') {
        buffered = []; bytes = 0;
      } else if (type === 'input_audio_buffer.commit' && hold) {
        send({ realtimeInput: { activityStart: {} } });
        for (const packet of buffered) send(packet);
        buffered = []; bytes = 0;
        send({ realtimeInput: { activityEnd: {} } });
      } else if (item?.type === 'message') {
        send({ realtimeInput: { text: item.content[0].text } });
      } else if (item?.type === 'function_call_output') {
        const call = calls.get(item.call_id);
        if (!call) return;
        calls.delete(item.call_id);
        send({ toolResponse: { functionResponses: [{ id: call.id, name: call.name, response: JSON.parse(item.output) }] } });
      }
    },
  };
}
