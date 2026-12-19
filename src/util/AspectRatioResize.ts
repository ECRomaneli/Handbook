import debounce from '@/util/Debounce';
import { BaseWindow, BrowserWindow, Input, MouseInputEvent, WebContents } from 'electron';

/**
 * Keep the window aspect ratio while resizing, when Shift is pressed at the beginning of the resize.
 * Relies on the "will-resize" event, which is only emitted on macOS and Windows.
 */
class AspectRatioResize {
  /** Fallback in case the "resized" event is not emitted. A resumed resize re-applies the same ratio. */
  private static readonly RESIZE_END_TIMEOUT = 500;
  private shiftPressed = false;

  /**
   * Track the Shift key state through the keyboard and mouse events of the web contents.
   * Mouse events keep the state fresh while the cursor moves towards the window edge.
   * Call it once per web contents, when it is created.
   */
  public watch(webContents: WebContents): void {
    webContents.on('before-input-event', (_e, input: Input) => {
      if (input.type !== 'keyDown' && input.type !== 'keyUp') { return; }
      this.shiftPressed = input.key === 'Shift' ? input.type === 'keyDown' : input.shift;
    });

    webContents.on('before-mouse-event', (_e, mouse: MouseInputEvent) => {
      this.shiftPressed = mouse.modifiers?.includes('shift') ?? false;
    });
  }

  /**
   * Lock the aspect ratio of the window during resizes started with Shift pressed.
   * Call it once per window, when it is created.
   */
  public enable(window: BaseWindow): void {
    const webContents = (window as BrowserWindow).webContents;
    webContents && this.watch(webContents);

    let isResizing = false;
    let isLocked = false;

    const endResize = () => {
      if (!isResizing) { return; }
      isResizing = false;
      isLocked && !window.isDestroyed() && window.setAspectRatio(0);
      isLocked = false;
    };
    const endResizeFallback = debounce(endResize, AspectRatioResize.RESIZE_END_TIMEOUT);

    window.on('will-resize', () => {
      if (!isResizing) {
        isResizing = true;
        isLocked = this.shiftPressed && !window.isMaximized() && !window.isFullScreen();
        if (isLocked) {
          const [width, height] = window.getContentSize();
          height > 0 ? window.setAspectRatio(width / height) : (isLocked = false);
        }
      }
      endResizeFallback();
    });

    window.on('resized', endResize);
    window.on('blur', () => { this.shiftPressed = false; });
  }
}

export default new AspectRatioResize();
