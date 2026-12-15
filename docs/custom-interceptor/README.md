# Fetch Interceptor (axios-style, pakai native fetch)

Wrapper tipis di atas `fetch` yang meniru API interceptor milik axios:
`interceptors.request.use()` dan `interceptors.response.use()`. Tanpa dependensi.

## Kenapa perlu
`fetch` tidak punya interceptor. Dengan wrapper ini kamu bisa menaruh logika
global (auth header, logging, refresh token, error handling) di satu tempat,
sama seperti di axios, saat migrasi dari axios ke fetch.

## Cara pakai

```js
import { createClient, HttpError } from "./fetch-interceptor.js";

const api = createClient({ baseURL: "https://api.example.com", timeout: 5000 });

// Request interceptor: terima config, kembalikan config (boleh async)
api.interceptors.request.use(config => {
  config.headers.Authorization = `Bearer ${getToken()}`;
  return config;
});

// Response interceptor: (fulfilled, rejected)
api.interceptors.response.use(
  res => res,
  err => { console.error(err.message); throw err; }
);

const { data } = await api.get("/users", { params: { page: 1 } });
await api.post("/users", { name: "Fern" });
```

## Penjelasan

| Bagian | Fungsi |
|---|---|
| `createClient({baseURL, headers, timeout})` | Membuat instance, mirip `axios.create()` |
| `interceptors.request.use(fn)` | Dijalankan sebelum fetch. Urutan dibalik (LIFO), seperti axios |
| `interceptors.response.use(ok, fail)` | Dijalankan setelah fetch. Urutan FIFO |
| `interceptors.X.eject(id)` | Mematikan interceptor (id dikembalikan dari `use`) |
| `HttpError` | Dilempar untuk status non-2xx; `err.response` berisi status, headers, data, config |
| `timeout` | Memakai `AbortController`; abort menghasilkan `HttpError` |

Perbedaan utama dengan axios:
- `fetch` tidak melempar error untuk 4xx/5xx, jadi wrapper ini yang melemparnya (sama seperti axios).
- Body JSON di-stringify dan header `Content-Type` diset otomatis.
- Response langsung berupa `{ data, status, headers }`, dengan `data` sudah di-parse.
- Retry setelah 401 cukup dengan memanggil `api.request(...)` lagi dari response interceptor.

## Catatan
- Interceptor request yang async tetap aman (di-`await`).
- Untuk upload, kirim `FormData` langsung sebagai `data`; header Content-Type tidak diset agar boundary dibuat browser.
- Kalau butuh fitur lanjutan (cancel token, progress upload, transformRequest), tambahkan di `dispatch()`.
