import AppState from '@/AppState';
import { DefaultBackgroundColor, Settings } from '@/data/Constants';
import Storage from '@/data/Storage';
import { PageView } from '@/model/Page';
import FramePropagator from '@/propagator/FramePropagator';
import ViewPropagator from '@/propagator/ViewPropagator';
import MenuService, { ContextMenuType } from '@/service/MenuService';
import PageService from '@/service/PageService';
import AspectRatioResize from '@/util/AspectRatioResize';
import { getAcceleratorByEvent } from '@/util/EventKeyCapture';
import { getExtensionForMime, getFiltersForMime } from '@/util/MimeTypes';
import WindowUtil from '@/util/WindowUtil';
import { BrowserWindow, clipboard, dialog, shell, WebContents, WebContentsView, WebContentsViewConstructorOptions } from 'electron';
import contextMenu from 'electron-context-menu';
import Findbar from 'electron-findbar';
import { writeFileSync } from 'fs';
import { EventEmitter } from 'stream';

export type ChildWebContents = WebContents & { __parent__?: WebContents };

class ViewService {
  private lastContextMenuLinkUrl = '';

  constructor() {
    this.registerEvents();
  }

  private registerEvents(): void {
    const redirectFocus = () => this.focus();
    FramePropagator.on('show', redirectFocus);
    ViewPropagator.on('attached', redirectFocus);
  }

  public getHomeUrl(WebContentsView: WebContentsView): string {
    return WebContentsView.webContents.getURL();
  }

  public createView(options: WebContentsViewConstructorOptions): PageView {
    const view = new WebContentsView(options);
    this.configureView(view);
    return view;
  }

  private configureView(view: WebContentsView): void {
    AspectRatioResize.watch(view.webContents);
    WindowUtil.fixUserAgent(view.webContents);
    this.buildContextMenu(view);
    this.handleChildWindows(view);
  }

  public closeView(view = this.getCurrentView()!): void {
    view.webContents.close();
  }

  public isMuted(view = this.getCurrentView()!): boolean {
    return view.webContents.isAudioMuted();
  }

  public toggleMute(view: WebContentsView, forceState?: boolean): void {
    const oldState = view.webContents.isAudioMuted();
    const newState = forceState !== undefined ? forceState : !oldState;
    if (oldState === newState) { return; }
    view.webContents.setAudioMuted(newState);
    view.webContents.emit('mute-status-changed');
  }

  public goBack(view = this.getCurrentView()!): void {
    const hist = view.webContents.navigationHistory;
    if (hist.canGoBack()) { hist.goBack(); }
  }

  public goForward(view = this.getCurrentView()!): void {
    const hist = view.webContents.navigationHistory;
    if (hist.canGoForward()) { hist.goForward(); }
  }

  public reload(view = this.getCurrentView()!): void {
    view.webContents.reload();
  }

  public isLoading(view = this.getCurrentView()!): boolean {
    return view.webContents.isLoading();
  }

  private focus(view = this.getCurrentView()): void {
    if (!view) { console.error('Cannot focus without view.'); return; }
    const wc = view.webContents;
    if (!wc || wc.isDestroyed()) { console.error('Cannot focus with destroyed view.'); return; }

    wc.focus();
  }

  public toggleFindbar(view: WebContentsView, show: boolean): void {
    const findbar = Findbar.fromIfExists(view.webContents)!;
    show ? findbar.open() : findbar.close();
  }

  public isFindbarFocused(view = this.getCurrentView()!): boolean {
    const findbar = Findbar.fromIfExists(view.webContents);
    return findbar?.isFocused() ?? false;
  }

  public getCurrentView(): WebContentsView | undefined {
    return AppState.currentPage?.view;
  }

  public getAllViews(): WebContentsView[] {
    return PageService.getAllActivePages().map((p) => p.view!);
  }

  public updateActiveViewSettings(id: string, value: unknown): void {
    ViewPropagator.sendToAllRenders('settings-updated', id, value);
  }

  /**
   * Create a new internal window with the same external ID, URL, bounds, visibility, and listeners.
   * @param oldView The view to be replaced. It will be destroyed at the end of the process.
   * @param options New options. If not present, the same options are going to be used.
   */
  public recreateView(oldView: WebContentsView, options: WebContentsViewConstructorOptions) {
    const newView = new WebContentsView(options);
    newView.setBounds(oldView.getBounds());
    this.isMuted(oldView) && newView.webContents.setAudioMuted(true);

    newView.webContents.navigationHistory.restore({
      entries: oldView.webContents.navigationHistory.getAllEntries(),
      index: oldView.webContents.navigationHistory.getActiveIndex(),
    });
    this.configureView(newView);
    return newView;
  }

  /**
     * Handle child windows.
     * @param parent
     */
  public handleChildWindows(parent: EventEmitter & { webContents: WebContents }, closestParent = parent): void {
    closestParent.webContents.on('did-create-window', (childWindow) => {
      const showCascade = () => !childWindow.isDestroyed() && childWindow.show();
      const hideCascade = () => !childWindow.isDestroyed() && childWindow.hide();

      childWindow.once('closed', () => {
        parent.off('show', showCascade);
        parent.off('hide', hideCascade);
        parent.off('attached', showCascade);
        parent.off('detached', hideCascade);
      });
      parent.on('show', showCascade);
      parent.on('hide', hideCascade);
      parent.on('attached', showCascade);
      parent.on('detached', hideCascade);

      const findbar = Findbar.from(childWindow);
      findbar.setWindowOptions({ alwaysOnTop: AppState.alwaysOnTop });
      findbar.setWindowHandler((findbar: BrowserWindow) => {
        findbar.setContentProtection(AppState.contentProtection);
        WindowUtil.setVisibleOnAllWorkspaces(findbar);
        WindowUtil.setDefaultAlwaysOnTopSettings(findbar);
      });

      childWindow.webContents.on('before-input-event', (e, input) => {
        if (input.type !== 'keyDown') { return; }
        if (!input.control && !input.meta && input.code !== 'Escape') { return; }

        const accelerator = getAcceleratorByEvent(input);
        if (accelerator === 'Ctrl+F' || (process.platform === 'darwin' && accelerator === 'Meta+F')) {
          e.preventDefault();
          findbar.open();
        } else if (accelerator === 'Esc' && findbar.isOpen()) {
          e.preventDefault();
          findbar.close();
        }
      });

      contextMenu({
        window: childWindow, append: () => [
          { label: AppState.strings.menu.find, click: () => findbar.open(), visible: childWindow.isVisible() },
          { label: AppState.strings.menu.back, click: () => childWindow.webContents.navigationHistory.goBack() },
          { label: AppState.strings.menu.forward, click: () => childWindow.webContents.navigationHistory.goForward() },
          { type: 'separator' },
          { label: AppState.strings.menu.refresh, click: () => childWindow.reload() },
          { type: 'separator' },
          // eslint-disable-next-line @stylistic/max-len
          { label: AppState.strings.menu.copyUrl, click: () => { clipboard.writeText(childWindow.webContents.getURL()); } },
          // eslint-disable-next-line @stylistic/max-len
          { label: AppState.strings.menu.openInBrowser, click: () => { shell.openExternal(childWindow.webContents.getURL()); } },
          { label: AppState.strings.menu.openDevTools, click: () => childWindow.webContents.openDevTools() },
        ],
      });
      childWindow.setContentProtection(AppState.contentProtection);
      WindowUtil.fixUserAgent(childWindow.webContents);
      WindowUtil.setDefaultAlwaysOnTopSettings(childWindow);
      AspectRatioResize.enable(childWindow);
      WindowUtil.setVisibleOnAllWorkspaces(childWindow);
      (childWindow.webContents as ChildWebContents).__parent__ = parent.webContents;
      this.handleChildWindows(parent, childWindow);
    })
      .setWindowOpenHandler((details) => {
        if (Storage.getSettings(Settings.USE_EXTERNAL_BROWSER)) {
          shell.openExternal(details.url);
          return { action: 'deny' };
        }

        return {
          action: 'allow',
          overrideBrowserWindowOptions: {
            width: Storage.getSettings(Settings.DEFAULT_WIDTH),
            height: Storage.getSettings(Settings.DEFAULT_HEIGHT),
            alwaysOnTop: AppState.alwaysOnTop,
            minimizable: false,
            fullscreenable: false,
            enableLargerThanScreen: true,
            skipTaskbar: !AppState.showInTaskbar,
            autoHideMenuBar: true,
            acceptFirstMouse: true,
            backgroundColor: DefaultBackgroundColor,
            webPreferences: {
              partition: Storage.getPartitionName(AppState.currentPage!.session),
            },
          },
        };
      });
  }

  /**
   * Build window right-click menu.
   */
  public buildContextMenu(view: WebContentsView) {
    contextMenu({
      window: view,
      showSearchWithGoogle: false,
      append: (_, parameters) => {
        this.lastContextMenuLinkUrl = parameters.linkURL;
        return [
          {
            label: AppState.strings.menu.save,
            visible: view.webContents.getURL().startsWith('data:'),
            click: async () => { saveBase64ToFile(view.webContents.getURL()); },
          },
          ...MenuService.getContextMenu(ContextMenuType.VIEW)!,
        ];
      },
    });
  }

  public getSelectedText(view = this.getCurrentView()!): Promise<string> {
    return view.webContents?.executeJavaScript('window.getSelection()?.toString()') ?? Promise.resolve('');
  }

  private openInChildWindow(url: string): void {
    const view = this.getCurrentView();
    if (!view) { console.error('Cannot open URL without view.'); return; }

    const childWindow = new BrowserWindow({
      width: Storage.getSettings(Settings.DEFAULT_WIDTH),
      height: Storage.getSettings(Settings.DEFAULT_HEIGHT),
      alwaysOnTop: AppState.alwaysOnTop,
      minimizable: false,
      enableLargerThanScreen: true,
      skipTaskbar: !AppState.showInTaskbar,
      autoHideMenuBar: true,
      acceptFirstMouse: true,
      backgroundColor: DefaultBackgroundColor,
      webPreferences: {
        partition: Storage.getPartitionName(AppState.currentPage!.session),
      },
    });

    view.webContents.emit('did-create-window', childWindow, { url });
    childWindow.loadURL(url);
  }

  public async printToPdf(view = this.getCurrentView()!): Promise<void> {
    try {
      const buffer = await view.webContents.printToPDF({ printBackground: true });
      const title = view.webContents.getTitle().replace(/[/\\?%*:|"<>]/g, '-') || 'page';
      const result = await dialog.showSaveDialog({
        title: AppState.strings.dialog.saveFile,
        defaultPath: `${title}.pdf`,
        filters: [{ name: 'PDF', extensions: ['pdf'] }],
      });
      if (!result.canceled && result.filePath) {
        writeFileSync(result.filePath, buffer);
      }
    } catch (error) {
      console.error('Error printing to PDF:', error);
    }
  }

  public async openQuickAction(urlTemplate: string, view = this.getCurrentView()!): Promise<void> {
    const text = await this.getSelectedText(view);
    const locale = AppState.language;
    const parts = locale.split('-');
    const variables: Record<string, string> = {
      language: parts[0],
      region: parts[1] ?? '',
      locale,
      encodedText: encodeURIComponent(text),
      text,
      encodedLink: encodeURIComponent(this.lastContextMenuLinkUrl),
      link: this.lastContextMenuLinkUrl,
    };

    const url = urlTemplate.replace(/\$\{ *(\w+) *\}/g, (_, key) => variables[key] ?? '');
    this.openInChildWindow(url);
  }

  public getRootWebContents(webContents: ChildWebContents): WebContents | undefined {
    return webContents.__parent__ ?? webContents;
  }
}

async function saveBase64ToFile(base64Data: string, suggestedName?: string) {
  try {
    let buffer, fileName, filters;

    // Check if it's a data URL with MIME type
    if (typeof base64Data === 'string' && base64Data.startsWith('data:')) {
      const matches = base64Data.match(/^data:([^;]+);base64,(.+)$/);
      if (matches && matches.length === 3) {
        const mimeType = matches[1];
        const base64 = matches[2];
        let category = mimeType.split('/')[0];
        if (category === 'application') { category = 'data'; }

        const extension = getExtensionForMime(mimeType);
        suggestedName = suggestedName || `${category}_${getFormatedDateString()}`;
        fileName = extension ? `${suggestedName}.${extension}` : suggestedName;
        filters = getFiltersForMime(mimeType);

        buffer = Buffer.from(base64, 'base64');
      } else {
        throw new Error('Invalid data URL format');
      }
    } else {
      // Treat as plain base64
      buffer = Buffer.from(base64Data, 'base64');
      fileName = suggestedName ?? `data_${getFormatedDateString()}`;
      filters = [{ name: 'All Files', extensions: ['*'] }];
    }

    // Show save dialog
    const result = await dialog.showSaveDialog({
      title: AppState.strings.dialog.saveFile,
      defaultPath: fileName,
      filters: filters,
    });

    if (!result.canceled && result.filePath) {
      writeFileSync(result.filePath, buffer);
      return true;
    }

    return false;
  } catch (error) {
    console.error('Error saving base64 data:', error);
    return false;
  }
}

function getFormatedDateString() {
  return new Date().toISOString().split('.')[0];
}

export default new ViewService();
