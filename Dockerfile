FROM node:22-bookworm-slim AS builder
WORKDIR /app

COPY package.json package-lock.json ./
COPY packages/blueprint/package.json packages/blueprint/
COPY packages/checker/package.json packages/checker/
COPY packages/cli/package.json packages/cli/
COPY packages/llm/package.json packages/llm/
COPY packages/ml/package.json packages/ml/
COPY packages/prompts/package.json packages/prompts/
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/

RUN npm ci

COPY . .
RUN npm run build

FROM node:22-bookworm-slim AS runner
WORKDIR /app

COPY package.json package-lock.json ./
COPY packages/blueprint/package.json packages/blueprint/
COPY packages/checker/package.json packages/checker/
COPY packages/cli/package.json packages/cli/
COPY packages/llm/package.json packages/llm/
COPY packages/ml/package.json packages/ml/
COPY packages/prompts/package.json packages/prompts/
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/

RUN npm ci --omit=dev

COPY --from=builder /app/packages/blueprint/dist ./packages/blueprint/dist
COPY --from=builder /app/packages/checker/dist ./packages/checker/dist
COPY --from=builder /app/packages/cli/dist ./packages/cli/dist
COPY --from=builder /app/packages/llm/dist ./packages/llm/dist
COPY --from=builder /app/packages/ml/dist ./packages/ml/dist
COPY --from=builder /app/packages/prompts/dist ./packages/prompts/dist
COPY --from=builder /app/packages/shared/dist ./packages/shared/dist
COPY --from=builder /app/apps/api/dist ./apps/api/dist
COPY --from=builder /app/apps/web/dist ./apps/web/dist
COPY --from=builder /app/fixtures ./fixtures
COPY --from=builder /app/ml/artifacts/ast-verifier.int8.onnx ./ml/artifacts/ast-verifier.int8.onnx
COPY --from=builder /app/ml/artifacts/ast_vocab.json ./ml/artifacts/ast_vocab.json

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=8787
ENV TRUST_PROXY=on
ENV DATABASE_FILE=/data/coach.db
ENV STATIC_DIR=/app/apps/web/dist

VOLUME ["/data"]
EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD node -e "fetch('http://127.0.0.1:8787/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["npm", "run", "start", "-w", "@coach/api"]
