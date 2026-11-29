import axios from 'axios';

const API_BASE = import.meta.env.VITE_API_URL || '';

const api = axios.create({
  baseURL: `${API_BASE}/api`,
  headers: {
    'Content-Type': 'application/json',
  },
});

api.interceptors.request.use((config) => {
  const token = localStorage.getItem('collabmd_token');
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

export function getErrorMessage(err, fallback = 'Something went wrong. Please try again.') {
  return err?.response?.data?.error?.message || err?.message || fallback;
}

// Auth API
export const authApi = {
  register: (payload) => api.post('/auth/register', payload).then((r) => r.data),
  login: (payload) => api.post('/auth/login', payload).then((r) => r.data),
  me: () => api.get('/auth/me').then((r) => r.data),
};

// Documents API
export const documentsApi = {
  list: (params = {}) => api.get('/documents', { params }).then((r) => r.data),
  create: (payload) => api.post('/documents', payload).then((r) => r.data),
  get: (id) => api.get(`/documents/${id}`).then((r) => r.data),
  update: (id, payload) => api.patch(`/documents/${id}`, payload).then((r) => r.data),
  remove: (id) => api.delete(`/documents/${id}`).then((r) => r.data),

  share: (id, payload) => api.post(`/documents/${id}/share`, payload).then((r) => r.data),
  updateRole: (id, userId, role) =>
    api.patch(`/documents/${id}/collaborators/${userId}`, { role }).then((r) => r.data),
  removeCollaborator: (id, userId) =>
    api.delete(`/documents/${id}/collaborators/${userId}`).then((r) => r.data),
  configureInviteLink: (id, payload) =>
    api.post(`/documents/${id}/invite-link`, payload).then((r) => r.data),
  joinByInvite: (token) => api.post(`/documents/join/${token}`).then((r) => r.data),
};

// Versions API
export const versionsApi = {
  list: (docId) => api.get(`/documents/${docId}/versions`).then((r) => r.data),
  get: (docId, versionId) => api.get(`/documents/${docId}/versions/${versionId}`).then((r) => r.data),
  createCheckpoint: (docId, label) =>
    api.post(`/documents/${docId}/versions`, { label }).then((r) => r.data),
  rollback: (docId, versionId) =>
    api.post(`/documents/${docId}/versions/${versionId}/rollback`).then((r) => r.data),
};

export default api;
