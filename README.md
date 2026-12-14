# JSON Server Mock API

This project implements a mock API server based on the swagger.json specification using json-server.

## Features

- Full CRUD operations for users, roles, and mitra entities
- Pagination support with `page` and `size` parameters
- Response formatting according to the API specification
- Health check endpoint

## Endpoints

### Users
- `GET /users` - Get all users with pagination
- `GET /users/:id` - Get a specific user
- `GET /users?search=:term` - Search users
- `GET /users?type=:type` - Filter users by type (internal/mitra)

### Other Endpoints
- `GET /mitra_list` - Get list of mitra companies
- `GET /roles` - Get list of roles
- `GET /health` - Health check

## Pagination

All list endpoints support pagination with the following parameters:
- `page` - Page number (0-indexed)
- `size` - Items per page (default: 10)

Example: `GET /users?page=0&size=5`

Response format:
```json
{
  "code": "200",
  "data": [...],
  "message": "Success",
  "meta": {
    "page": 0,
    "size": 5,
    "total_items": 25,
    "total_pages": 5
  },
  "time": "2023-01-01T00:00:00Z"
}
```

## Limitations

Due to json-server's architecture, the exact API paths from swagger.json (like `/backoffice/api/v1/users`) cannot be directly mapped while preserving query parameter functionality. The current implementation uses the direct endpoints which follow the same data structure and pagination patterns as specified in the swagger.

## Usage

Start the mock server:
```bash
npx json-server db.json --port 4010 -m middleware.cjs
```

---

# Mock Login with DummyJSON

This project uses [DummyJSON](https://dummyjson.com) as a free fake REST API to simulate backend authentication during development. No local mock server is needed.

## How It Works

- `.env.development` sets `VITE_APP_BASE_URL=https://dummyjson.com`
- `src/libs/axios-instances.ts` creates `axiosBase` with that baseURL
- The login form (`src/modules/auth/components/form/LoginForm.vue`) calls `useLogin()` → `loginDefault()` (src/modules/auth/api/authService.ts), which POSTs to `https://dummyjson.com/auth/login`
- On success, the response (including `accessToken` and `refreshToken`) is stored in localStorage under the `user_cred` key via the Pinia auth store (`src/stores/useAuthStore.ts`), then redirects to `/`

## Usage

Start the dev server:

```bash
pnpm dev
```

Open `/auth/login` and log in with one of the DummyJSON test users:

- Username: `emilys`
- Password: `emilyspass`

A full list of test users is available at https://dummyjson.com/users

## Notes

- DummyJSON access tokens expire after 1 hour; use the refresh token flow (`refreshToken` in `src/modules/auth/api/authService.ts`) to renew.
- The old fetch-interception mock in `src/mocks/` (`admin@example.com` / `password123`) is no longer wired up; the login flow uses DummyJSON instead.
