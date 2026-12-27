FROM node:20-alpine AS deps
WORKDIR /app
COPY package.json pnpm-workspace.yaml turbo.json ./
COPY packages ./packages
COPY services ./services
RUN corepack enable && corepack prepare pnpm@9 --activate && pnpm install --frozen-lockfile && pnpm -w build

FROM node:20-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=deps /app/services/server/dist ./services/server/dist
COPY --from=deps /app/packages ./packages
EXPOSE 8787
CMD ["node", "services/server/dist/index.js"]
