FROM node:22-alpine AS base
WORKDIR /app

COPY package.json ./
COPY packages/shared-schemas ./packages/shared-schemas
COPY apps/api/package.json ./apps/api/package.json
COPY apps/api/prisma ./apps/api/prisma
COPY apps/api/src/modules/loops/loopStateMachine.js ./apps/api/src/modules/loops/loopStateMachine.js
COPY apps/api/src/middleware/errorHandler.js ./apps/api/src/middleware/errorHandler.js
COPY services/temporal-worker/package.json ./services/temporal-worker/

RUN npm install --workspace=services/temporal-worker --workspace=packages/shared-schemas
RUN npx prisma generate --schema=apps/api/prisma/schema.prisma

COPY services/temporal-worker ./services/temporal-worker
RUN npm --workspace=services/temporal-worker run build

EXPOSE 8090
CMD ["npm", "--workspace=services/temporal-worker", "run", "start"]
