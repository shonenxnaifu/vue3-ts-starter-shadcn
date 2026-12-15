// example.js
import { createClient, HttpError } from "./fetch-interceptor.js";

const api = createClient({ baseURL: "https://api.example.com", timeout: 5000 });

// 1) Request interceptor: attach auth token
let token = "dummy-token";
api.interceptors.request.use(config => {
  config.headers.Authorization = `Bearer ${token}`;
  return config;
});

// 2) Response interceptor: unwrap data + global error handling
api.interceptors.response.use(
  res => res,
  async err => {
    if (err instanceof HttpError && err.response?.status === 401) {
      token = await refreshToken();          // retry once after refresh
      return api.request({ ...err.response.config, headers: { Authorization: `Bearer ${token}` } });
    }
    console.error("API error:", err.message);
    throw err;
  }
);

async function refreshToken() { return "new-token"; }

const { data } = await api.get("/users", { params: { page: 1 } });
console.log(data);
