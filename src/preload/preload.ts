import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { Events, Invoke, type RendererApi } from '../shared/types';

function on<T>(channel: string, cb: (payload: T) => void): () => void {
  const listener = (_e: IpcRendererEvent, payload: T) => cb(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

const api: RendererApi = {
  getState: () => ipcRenderer.invoke(Invoke.getState),
  onAutoStatus: (cb) => on(Events.autoStatus, cb),
  onSettings: (cb) => on(Events.settings, cb),
  onGames: (cb) => on(Events.games, cb),
  connectRecorder: () => ipcRenderer.invoke(Invoke.connectRecorder),
  disconnectRecorder: () => ipcRenderer.invoke(Invoke.disconnectRecorder),
  startBuffer: () => ipcRenderer.invoke(Invoke.startBuffer),
  stopBuffer: () => ipcRenderer.invoke(Invoke.stopBuffer),
  mark: () => ipcRenderer.invoke(Invoke.mark),
  updateSettings: (patch) => ipcRenderer.invoke(Invoke.updateSettings, patch),
  chooseOutputDir: () => ipcRenderer.invoke(Invoke.chooseOutputDir),
  deleteClip: (id, deleteFile) => ipcRenderer.invoke(Invoke.deleteClip, id, deleteFile),
  revealClip: (id) => ipcRenderer.invoke(Invoke.revealClip, id),
  exportClip: (id) => ipcRenderer.invoke(Invoke.exportClip, id),
  setClipKept: (id, kept) => ipcRenderer.invoke(Invoke.setClipKept, id, kept),
  storageInfo: () => ipcRenderer.invoke(Invoke.storageInfo),
  listMics: () => ipcRenderer.invoke(Invoke.listMics),
  setClipFeedback: (id, feedback) => ipcRenderer.invoke(Invoke.setClipFeedback, id, feedback),
  deleteClipsPermanently: (ids) => ipcRenderer.invoke(Invoke.deleteClipsPermanently, ids),
  deleteMatches: (list) => ipcRenderer.invoke(Invoke.deleteMatches, list),
  recordCheck: () => ipcRenderer.invoke(Invoke.recordCheck),
  feedbackReport: () => ipcRenderer.invoke(Invoke.feedbackReport),
  setGameCharacter: (gameId: string, name: string) => ipcRenderer.invoke(Invoke.setGameCharacter, gameId, name),
  captureFrame: () => ipcRenderer.invoke(Invoke.captureFrame),
  openImageFile: () => ipcRenderer.invoke(Invoke.openImageFile),
  getRois: (w, h) => ipcRenderer.invoke(Invoke.getRois, w, h),
  saveRoiCheck: (overlay, raw) => ipcRenderer.invoke(Invoke.saveRoiCheck, overlay, raw),
  onRecorderStatus: (cb) => on(Events.recorderStatus, cb),
  onPending: (cb) => on(Events.pending, cb),
  onClips: (cb) => on(Events.clips, cb),
  onNotice: (cb) => on(Events.notice, cb),
  onClipAdded: (cb) => on(Events.clipAdded, cb),
  onConfirmQuit: (cb) => on(Events.confirmQuit, cb),
  quitApp: () => ipcRenderer.invoke(Invoke.quitApp),
  hideToTray: () => ipcRenderer.invoke(Invoke.hideToTray),
  reportError: (e) => ipcRenderer.invoke(Invoke.reportError, e),
  openFeedback: () => ipcRenderer.invoke(Invoke.openFeedback),
  onUpdate: (cb) => on(Events.update, cb),
  openUpdate: () => ipcRenderer.invoke(Invoke.openUpdate),
  appVersion: () => ipcRenderer.invoke(Invoke.appVersion),
  checkUpdateNow: () => ipcRenderer.invoke(Invoke.checkUpdateNow),
  openAppLink: (link) => ipcRenderer.invoke(Invoke.openAppLink, link),
  dismissUpdate: () => ipcRenderer.invoke(Invoke.dismissUpdate),
  onDetector: (cb) => on(Events.detector, cb),
  digitCollection: () => ipcRenderer.invoke(Invoke.digitCollection),
  buildDigitTemplates: (labels) => ipcRenderer.invoke(Invoke.buildDigitTemplates, labels),
  resetDigitCollection: () => ipcRenderer.invoke(Invoke.resetDigitCollection),
  calibStatus: () => ipcRenderer.invoke(Invoke.calibStatus),
  calibOpenVideo: () => ipcRenderer.invoke(Invoke.calibOpenVideo),
  calibSaveMarks: (file, marks) => ipcRenderer.invoke(Invoke.calibSaveMarks, file, marks),
  calibAnalyze: (file, marks) => ipcRenderer.invoke(Invoke.calibAnalyze, file, marks),
  calibApply: (file, marks) => ipcRenderer.invoke(Invoke.calibApply, file, marks),
  calibReset: () => ipcRenderer.invoke(Invoke.calibReset),
  calibCancel: () => ipcRenderer.invoke(Invoke.calibCancel),
  onCalibProgress: (cb) => on(Events.calibProgress, cb),
};

contextBridge.exposeInMainWorld('api', api);
