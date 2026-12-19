import AppState from '@/AppState';
import { OS } from '@/data/Constants';
import type { ChildWebContents } from '@/service/ViewService';
import { app, BaseWindow, BrowserWindow, WebContents, WebContentsView } from 'electron';

class WindowUtil {
  private static readonly DEFAULT_LEVEL = 1;
  private static readonly MODAL_LEVEL = 2;

  public static getWindowFromWebContents(w: WebContents): BaseWindow | undefined {
    const allWindows = BaseWindow.getAllWindows();
    for (const win of allWindows) {
      if ((win as BrowserWindow).webContents === w) { return win; }
      if (!win.contentView) { continue; }
      for (const child of win.contentView.children) {
        if ((child as WebContentsView).webContents === w) { return win; }
      }
    }
    return undefined;
  }

  /**
   * Fix the webcontents userAgent removing the app tag. Some websites disallow features based on this.
   * @param {WebContents} webContents
   */
  public static fixUserAgent(webContents: WebContents): void {
    webContents.setUserAgent(webContents.getUserAgent().replace(/ handbook[^ ]+/i, ''));
  }

  /**
   * Apply the always-on-top setting. Modals use a higher relative level to stay above the other windows.
   */
  public static setDefaultAlwaysOnTopSettings(window: BaseWindow, relativeLevel = WindowUtil.DEFAULT_LEVEL): void {
    window.setAlwaysOnTop(AppState.alwaysOnTop, 'modal-panel', relativeLevel);
  }

  public static setModalAlwaysOnTopSettings(window: BaseWindow): void {
    WindowUtil.setDefaultAlwaysOnTopSettings(window, WindowUtil.MODAL_LEVEL);
  }

  public static updateAlwaysOnTopForAllWindows(): void {
    BaseWindow.getAllWindows().forEach((window) => WindowUtil.setDefaultAlwaysOnTopSettings(window));
  }

  /**
   * Keep the window visible on all workspaces and over fullscreen apps.
   * Skip the process type transformation on macOS, otherwise every call hides the Dock icon.
   */
  public static setVisibleOnAllWorkspaces(window: BaseWindow): void {
    window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
  }

  /**
   * Show or hide the app in the taskbar (Windows) or the Dock (macOS).
   * On Windows, only the frame and the windows opened by pages are listed in the taskbar.
   */
  public static updateTaskbarVisibility(): void {
    if (OS.IS_DARWIN) {
      AppState.showInTaskbar ? app.dock!.show() : app.dock!.hide();
      return;
    }
    BaseWindow.getAllWindows()
      .filter((window) => window === AppState.frame || WindowUtil.isChildWindow(window))
      .forEach((window) => window.setSkipTaskbar(!AppState.showInTaskbar));
  }

  private static isChildWindow(window: BaseWindow): boolean {
    return ((window as BrowserWindow).webContents as ChildWebContents | undefined)?.__parent__ !== undefined;
  }
}

export default WindowUtil;
