export class DesktopMutex {
  #holder = null;

  tryAcquire(info) {
    if (this.#holder !== null) {
      return { ok: false, holder: { ...this.#holder } };
    }
    const token = Symbol('desktop-lock');
    this.#holder = {
      token,
      ownerId: String(info?.ownerId || 'unknown'),
      goal: String(info?.goal || ''),
      acquiredAt: Date.now(),
    };
    let released = false;
    return {
      ok: true,
      release: () => {
        if (released) return;
        released = true;
        if (this.#holder && this.#holder.token === token) {
          this.#holder = null;
        }
      },
    };
  }

  status() {
    if (!this.#holder) return { locked: false, holder: null };
    return {
      locked: true,
      holder: {
        ownerId: this.#holder.ownerId,
        goal: this.#holder.goal,
        acquiredAt: this.#holder.acquiredAt,
      },
    };
  }
}
