FROM node:20-alpine
WORKDIR /app
COPY package.json pnpm-workspace.yaml turbo.json ./
COPY services/ui ./services/ui
RUN corepack enable && corepack prepare pnpm@9 --activate && pnpm install --frozen-lockfile && pnpm -w --filter @imagevc/ui build
EXPOSE 3000
CMD ["pnpm", "-w", "--filter", "@imagevc/ui", "start"]
