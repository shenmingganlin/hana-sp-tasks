export function createDriver(doc) {
  const find = (selector) => doc?.querySelector?.(selector) ?? null;
  return {
    find,
    click(selector) {
      const element = find(selector);
      if (!element || typeof element.click !== "function") return false;
      element.click();
      return true;
    },
    fill(selector, value) {
      const element = find(selector);
      if (!element || typeof value !== "string") return false;
      element.value = value;
      element.dispatchEvent?.(new Event("input", { bubbles: true }));
      return true;
    },
    select(selector, value) {
      const element = find(selector);
      if (!element || typeof value !== "string") return false;
      element.value = value;
      element.dispatchEvent?.(new Event("change", { bubbles: true }));
      return true;
    },
    async waitFor(selector, timeoutMs = 1000) {
      const started = Date.now();
      while (Date.now() - started <= timeoutMs) {
        const element = find(selector);
        if (element) return element;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      return null;
    },
    readText(selector) {
      const element = find(selector);
      return typeof element?.textContent === "string" ? element.textContent : null;
    },
    openMenu(triggerSelector) {
      return this.click(triggerSelector);
    },
    closeDialog() {
      if (typeof doc?.dispatchEvent !== "function") return false;
      const event = typeof KeyboardEvent === "function"
        ? new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
        : new Event("keydown", { bubbles: true });
      doc.dispatchEvent(event);
      return true;
    },
  };
}
