/** Layout coordinates of the area still visible above the software keyboard. */
export function clampMeetingWindowPosition(
  size: { width: number; height: number },
  position: { x: number; y: number },
) {
  const viewport = window.visualViewport;
  const left = viewport?.offsetLeft ?? 0;
  const top = viewport?.offsetTop ?? 0;
  return {
    x: Math.max(
      left,
      Math.min(
        position.x,
        left + (viewport?.width ?? window.innerWidth) - size.width,
      ),
    ),
    y: Math.max(
      top,
      Math.min(
        position.y,
        top + (viewport?.height ?? window.innerHeight) - size.height,
      ),
    ),
  };
}

export function updateMeetingWindowViewport(panel: HTMLElement) {
  panel.style.setProperty(
    "--meeting-viewport-width",
    `${window.visualViewport?.width ?? window.innerWidth}px`,
  );
  panel.style.setProperty(
    "--meeting-viewport-height",
    `${window.visualViewport?.height ?? window.innerHeight}px`,
  );
}

/** Move a hosted meeting without navigating or replacing its iframe. */
export function bindMeetingWindowDrag(
  panel: HTMLElement,
  handle: HTMLElement,
  onTap?: () => void,
  onDrag?: () => void,
) {
  const initial = panel.getBoundingClientRect();
  // Viewport changes only alter the rendered position, never the user's choice.
  let preferred = { x: initial.left, y: initial.top };
  let gesture:
    | {
        pointer: number;
        x: number;
        y: number;
        left: number;
        top: number;
        moved: boolean;
      }
    | undefined;
  const place = (left: number, top: number) => {
    const bounds = panel.getBoundingClientRect();
    const position = clampMeetingWindowPosition(bounds, { x: left, y: top });
    panel.style.left = `${position.x}px`;
    panel.style.top = `${position.y}px`;
    panel.style.right = "auto";
    panel.style.bottom = "auto";
    return position;
  };
  const down = (event: PointerEvent) => {
    if (!event.isPrimary || event.button !== 0 || gesture) return;
    const bounds = panel.getBoundingClientRect();
    gesture = {
      pointer: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      left: bounds.left,
      top: bounds.top,
      moved: false,
    };
    event.preventDefault();
    handle.setPointerCapture(event.pointerId);
  };
  const move = (event: PointerEvent) => {
    if (gesture?.pointer !== event.pointerId) return;
    if (
      !gesture.moved &&
      Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) < 6
    )
      return;
    if (!gesture.moved) onDrag?.();
    gesture.moved = true;
    preferred = place(
      gesture.left + event.clientX - gesture.x,
      gesture.top + event.clientY - gesture.y,
    );
  };
  const end = (event: PointerEvent) => {
    if (gesture?.pointer !== event.pointerId) return;
    const tapped = !gesture.moved && event.type === "pointerup";
    gesture = undefined;
    if (handle.hasPointerCapture?.(event.pointerId))
      handle.releasePointerCapture(event.pointerId);
    if (tapped) onTap?.();
  };
  const resize = () => {
    updateMeetingWindowViewport(panel);
    place(preferred.x, preferred.y);
  };
  const key = (event: KeyboardEvent) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onTap?.();
      return;
    }
    const direction = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
    }[event.key];
    if (!direction) return;
    event.preventDefault();
    const bounds = panel.getBoundingClientRect();
    preferred = place(
      bounds.left + direction[0] * 16,
      bounds.top + direction[1] * 16,
    );
  };
  handle.addEventListener("pointerdown", down);
  handle.addEventListener("pointermove", move);
  handle.addEventListener("pointerup", end);
  handle.addEventListener("pointercancel", end);
  handle.addEventListener("lostpointercapture", end);
  handle.addEventListener("keydown", key);
  window.addEventListener("resize", resize);
  window.visualViewport?.addEventListener("resize", resize);
  window.visualViewport?.addEventListener("scroll", resize);
  const observer =
    typeof ResizeObserver === "undefined" ? null : new ResizeObserver(resize);
  observer?.observe(panel);
  resize();
  return () => {
    observer?.disconnect();
    if (gesture && handle.hasPointerCapture?.(gesture.pointer))
      handle.releasePointerCapture(gesture.pointer);
    handle.removeEventListener("pointerdown", down);
    handle.removeEventListener("pointermove", move);
    handle.removeEventListener("pointerup", end);
    handle.removeEventListener("pointercancel", end);
    handle.removeEventListener("lostpointercapture", end);
    handle.removeEventListener("keydown", key);
    window.removeEventListener("resize", resize);
    window.visualViewport?.removeEventListener("resize", resize);
    window.visualViewport?.removeEventListener("scroll", resize);
    panel.style.removeProperty("--meeting-viewport-width");
    panel.style.removeProperty("--meeting-viewport-height");
  };
}
