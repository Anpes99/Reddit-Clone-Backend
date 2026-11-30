# Build the React frontend
FROM node:22-bookworm-slim AS frontend
WORKDIR /frontend
COPY Reddit-Clone-Frontend/package.json Reddit-Clone-Frontend/package-lock.json ./
RUN npm ci
COPY Reddit-Clone-Frontend/ ./
RUN npm run build

# Backend serves the API, websockets and the built frontend
FROM node:22-bookworm-slim
WORKDIR /app
COPY Reddit-Clone-Backend/package.json Reddit-Clone-Backend/package-lock.json ./
# Dev dependencies are kept because sequelize-cli (used by the migration step) is one
RUN npm ci
COPY Reddit-Clone-Backend/ ./
COPY --from=frontend /frontend/build ./build
RUN npm run build

ENV NODE_ENV=production
EXPOSE 3001
# Starts the API only. Migrations run separately, once per deploy, before the
# app starts (docker compose's migrate service or a Kubernetes Job):
#   npm run db:migrate:prod
# Worker and cron use this same image with a different command:
#   node dist/worker.js    /    node dist/cronjobs.js
# node runs directly (no npm/cross-env wrapper) so it receives SIGTERM.
CMD ["node", "--enable-source-maps", "dist/index.js"]
