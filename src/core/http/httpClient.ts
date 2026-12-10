// Port of AuthInterceptors.ts (Angular HttpInterceptorFn) to an axios instance.
//
//  - public auth endpoints are sent untouched
//  - protected lead and enquiry APIs use the same JWT flow as other ERP services
//  - valid access token  -> Authorization: Bearer <token>
//  - expired / missing access token + refresh token -> refresh first, then send
//  - 401 from server -> refresh once (shared between parallel requests) and retry
//  - refresh fails / nothing to refresh with -> clear session and go to /login
import axios, { AxiosError, CanceledError, type AxiosAdapter, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios';
import { mutationFailureStatus } from '@/core/http/errors';
import { API_ENDPOINTS } from '@/core/config/api-endpoints';
import { tokenService } from '@/core/services/tokenService';
import { authService } from '@/core/auth/authService';
import { userSession } from '@/core/auth/session';
import { isStudentOnlyAccount } from '@/core/auth/tokenIdentity';
import { navigateTo } from '@/core/navigation';
import type { LoginResponse } from '@/types/user';

export const http = axios.create();

const GET_CACHE_TTL_MS = 12_000;
const LOOKUP_CACHE_TTL_MS = 60_000;
const lookupUrls = new Set([
  `${API_ENDPOINTS.branch}/get-all`,
  `${API_ENDPOINTS.roles}/get-roles`,
  `${API_ENDPOINTS.lead}/LeadSource/GetAll`,
  `${API_ENDPOINTS.lead}/Qualification/GetAll`,
  `${API_ENDPOINTS.user}/get-trainers`,
]);
const getCache = new Map<string, { expiresAt: number; response?: AxiosResponse; pending?: Promise<AxiosResponse> }>();

function pruneGetCache(now: number): void {
  for (const [key, entry] of getCache) {
    if (!entry.pending && entry.expiresAt <= now) getCache.delete(key);
  }
  while (getCache.size > 250) {
    const oldestKey = getCache.keys().next().value;
    if (oldestKey === undefined) break;
    getCache.delete(oldestKey);
  }
}

function withShortGetCache(config: SessionRequestConfig, accessToken: string): InternalAxiosRequestConfig {
  if (config.method?.toLowerCase() !== 'get' || config.headers.get('Cache-Control') === 'no-cache') return config;

  const ttl = lookupUrls.has(config.url ?? '') ? LOOKUP_CACHE_TTL_MS : GET_CACHE_TTL_MS;
  const cacheKey = JSON.stringify([
    config._session?.generation, config._session?.username, accessToken, axios.getUri(config), config.responseType ?? 'json',
  ]);
  const originalAdapter = axios.getAdapter(axios.defaults.adapter) as AxiosAdapter;

  config.adapter = async (requestConfig): Promise<AxiosResponse> => {
    const now = Date.now();
    pruneGetCache(now);
    const cached = getCache.get(cacheKey);

    if (cached?.response && cached.expiresAt > now) return { ...cached.response, config: requestConfig };

    if (cached?.pending) {
      try {
        return { ...await cached.pending, config: requestConfig };
      } catch (error) {
        // Keep retry state local to each caller sharing the same network request.
        if (axios.isAxiosError(error) && error.response?.status === 401) {
          const response = { ...error.response, config: requestConfig };
          throw AxiosError.from(error, error.code, requestConfig, error.request, response);
        }
        throw error;
      }
    }

    const pending: Promise<AxiosResponse> = originalAdapter(requestConfig)
      .then((response) => {
        // A successful write may have invalidated this entry while the GET was pending.
        if (getCache.get(cacheKey)?.pending !== pending) return response;
        if (response.status >= 200 && response.status < 300
          && requestConfig.responseType !== 'blob'
          && requestConfig.responseType !== 'arraybuffer'
          && requestConfig.responseType !== 'stream') {
          getCache.set(cacheKey, { expiresAt: Date.now() + ttl, response });
        } else {
          getCache.delete(cacheKey);
        }
        return response;
      })
      .catch((error: unknown) => {
        if (getCache.get(cacheKey)?.pending === pending) getCache.delete(cacheKey);
        throw error;
      });

    getCache.set(cacheKey, { expiresAt: Number.POSITIVE_INFINITY, pending });
    const response = await pending;
    return { ...response, config: requestConfig };
  };

  return config;
}

// separate instance without interceptors, used only to call /refresh
const rawHttp = axios.create();

const PUBLIC_URLS = [
  '/api/Auth/login',
  '/api/Auth/refresh',
  '/api/StudentLogin/forgot-password',
  '/api/StudentLogin/reset-password',
  '/api/account/forgot-password',
  '/api/account/reset-password',
];

const isPublic = (url: string) => PUBLIC_URLS.some((p) => url.includes(p));

function redirectToLogin() {
  console.log('Session expired. Redirecting to login.');
  authService.clearSession();
  navigateTo('/login');
}

interface SessionScope {
  generation: number;
  username: string | null;
}

type SessionRequestConfig = InternalAxiosRequestConfig & {
  _session?: SessionScope;
  _retried?: boolean;
};

function getSessionScope(): SessionScope {
  return { generation: userSession.getSnapshot().generation, username: localStorage.getItem('username') };
}

function isCurrentSession(session: SessionScope): boolean {
  return userSession.getSnapshot().generation === session.generation
    && localStorage.getItem('username') === session.username;
}

function requireCurrentSession(session: SessionScope): void {
  if (!isCurrentSession(session)) throw new CanceledError('Authentication session changed');
}

let refreshRequest: { session: SessionScope; refreshToken: string; promise: Promise<string> } | null = null;

function refreshAccessToken(session: SessionScope): Promise<string> {
  requireCurrentSession(session);
  const refreshToken = tokenService.getRefreshToken();
  if (!refreshToken) {
    redirectToLogin();
    return Promise.reject(new Error('Refresh token not available'));
  }

  if (refreshRequest?.refreshToken === refreshToken && isCurrentSession(refreshRequest.session)) {
    return refreshRequest.promise;
  }

  const canApplyRefresh = () => isCurrentSession(session) && tokenService.getRefreshToken() === refreshToken;
  const promise = rawHttp
    .post<LoginResponse>(`${API_ENDPOINTS.auth}/refresh`, { refreshToken })
    .then(({ data }) => {
      if (!canApplyRefresh()) throw new CanceledError('Authentication session changed');
      authService.saveLoginData(data.token, data.refreshToken);
      return data.token;
    })
    .catch((error: unknown) => {
      if (canApplyRefresh()) {
        console.error('Refresh token failed.', error instanceof Error ? error.message : '');
        redirectToLogin();
      }
      throw error;
    })
    .finally(() => {
      if (refreshRequest?.promise === promise) refreshRequest = null;
    });

  refreshRequest = { session, refreshToken, promise };
  return promise;
}

function setBearer(config: InternalAxiosRequestConfig, token: string) {
  config.headers.set('Authorization', `Bearer ${token}`);
}

http.interceptors.request.use(async (config: SessionRequestConfig) => {
  const url = config.url ?? '';
  if (isPublic(url)) return config;

  const session = config._session ?? getSessionScope();
  requireCurrentSession(session);
  config._session = session;
  const token = tokenService.getAccessToken();

  if (token && !tokenService.isAccessTokenExpired()) {
    setBearer(config, token);
    return withShortGetCache(config, token);
  }

  if (token || tokenService.getRefreshToken()) {
    const newToken = await refreshAccessToken(session);
    requireCurrentSession(session);
    setBearer(config, newToken);
    return withShortGetCache(config, newToken);
  }

  redirectToLogin();
  throw new Error('Authentication required');
});

http.interceptors.response.use(
  (response) => {
    const { _session } = response.config as SessionRequestConfig;
    if (_session) requireCurrentSession(_session);
    if (response.config.method?.toLowerCase() !== 'get') {
      getCache.clear();
      // Only form mutations: preserve login, token refresh and read behavior.
      const method = response.config.method?.toLowerCase() ?? '';
      const url = response.config.url ?? '';
      if (['post', 'put', 'patch', 'delete'].includes(method) &&
          /\/api\/(?:Lead|LeadFollowup|LeadSource|Enquiry|EnquiryFollowup|Qualification|Training\w+|StudentRegistration|Registration|StudentDetails|StudentPayment|StudentQualification|Batch\w*|ScheduleAttendance|Attendance|UserRole|Role|roles|role-menu|menu|Branch|UserProfile|User)\/|\/api\/Auth\/register-employee$|\/api\/account\/change-password$/i.test(url) &&
          mutationFailureStatus(response.data) !== undefined) {
        throw new AxiosError('The save was rejected.', undefined, response.config, undefined, response);
      }
    }
    return response;
  },
  async (error: AxiosError) => {
    const config = error.config as SessionRequestConfig | undefined;
    const session = config?._session;
    if (error.response?.status !== 401 || !session || config._retried) {
      throw error;
    }

    requireCurrentSession(session);
    // A wrong current password can return 401. Do not turn that validation
    // failure into a staff-token refresh or logout while the student token is valid.
    if (config.url === `${API_ENDPOINTS.studentLogin}/change-password` &&
        config.method?.toLowerCase() === 'post' && !tokenService.isAccessTokenExpired()) {
      throw error;
    }

    // A separate service may reject an otherwise valid student JWT.
    // Keep these registration-scoped GET failures local; never use staff credentials.
    const studentAssignmentPrefix = `${API_ENDPOINTS.batchManagement}/BatchStudent/GetStudentsByRegistrationId/`;
    const studentAttendancePrefix = `${API_ENDPOINTS.trainer}/Attendance/get-student-attendance-details/`;
    const url = config.url ?? '';
    const isStudentAssignmentLookup = url.startsWith(studentAssignmentPrefix) &&
      /^\d+$/.test(url.slice(studentAssignmentPrefix.length));
    const isStudentAttendanceLookup = url.startsWith(studentAttendancePrefix) &&
      /^\d+\/batch\/\d+$/.test(url.slice(studentAttendancePrefix.length));
    if (config.method?.toLowerCase() === 'get' &&
        (isStudentAssignmentLookup || isStudentAttendanceLookup) &&
        isStudentOnlyAccount(userSession.roles) &&
        !tokenService.isAccessTokenExpired()) {
      throw error;
    }

    config._retried = true;
    const currentToken = tokenService.getAccessToken();
    // Another request may have already refreshed the token since this request was sent.
    if (!currentToken || config.headers.get('Authorization') === `Bearer ${currentToken}`) {
      await refreshAccessToken(session);
    }
    return http.request(config);
  },
);
