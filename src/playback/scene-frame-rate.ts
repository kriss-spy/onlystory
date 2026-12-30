// Only limit recurring draws. A new passage or resize can always request a
// fresh frame. Reading focus on each tick also covers scenes loaded after blur.
export class SceneFrameRate {
  limitWhenUnfocused = false;
  private nextDraw = 0;

  refresh() {
    this.nextDraw = 0;
  }

  shouldDraw() {
    if (!this.limitWhenUnfocused || document.hasFocus()) {
      this.refresh();
      return true;
    }
    const now = performance.now();
    if (now < this.nextDraw) return false;
    this.nextDraw = now + 500;
    return true;
  }
}
