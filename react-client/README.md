# TheUniGallery React client

This React app contains the TheUniGallery splash, login, registration, and protected home flow. Users choose Student or Digital Creator during registration; the selected role is saved by the Node API, and sign-in proceeds directly to the home route.

## Run locally

For the production-style local URL (`http://localhost:3000`), build React and start the Node API/server:

```sh
npm --prefix react-client run build
npm start
```

For Vite development with hot reload, start the Node server in one terminal and run this in another:

```sh
cd react-client
npm run dev
```

Open `http://localhost:5173/`. Vite proxies API requests to `http://localhost:3000`.

Set `VITE_API_BASE` in `react-client/.env.local` only when the API is on a different origin. For credentialed cross-origin requests, add the app origin to the server's `CORS_ALLOWED_ORIGINS`.
