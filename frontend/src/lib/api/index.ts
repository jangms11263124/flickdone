export {
  ApiError,
  NETWORK_ERROR,
  UNEXPECTED_RESPONSE,
  isApiError,
} from './api-error';
export {
  apiRequest,
  createIdempotencyKey,
  type ApiRequestOptions,
} from './client';
export {
  apiDownload,
  fileNameFromDisposition,
  type DownloadedFile,
} from './download';
export {
  RECONNECT_MS,
  SILENCE_MS,
  backoffMs,
  isFatalStreamError,
  openEventStream,
  watchEventStream,
  type EventStreamHandlers,
  type EventStreamWatch,
} from './event-stream';
export {
  AUTH_AUDIENCE_HEADER,
  getAuthAudience,
  onAuthAudienceChange,
  setAuthAudience,
  type AuthAudience,
} from './auth-audience';
export {
  getAccessToken,
  onSessionExpired,
  refreshAccessToken,
  setAccessToken,
} from './access-token';
export {
  ensureGuestSession,
  resetGuestSession,
  withGuestSession,
} from './guest-session';
