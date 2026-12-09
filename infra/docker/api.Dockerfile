FROM node:22-alpine AS base
WORKDIR /app

COPY package.json ./
COPY packages/shared-schemas ./packages/shared-schemas
COPY apps/api/package.json ./apps/api/

RUN npm install --workspace=apps/api --workspace=packages/shared-schemas

COPY apps/api ./apps/api
RUN npm --workspace=apps/api run prisma:generate

EXPOSE 4000
CMD ["npm", "--workspace=apps/api", "run", "start"]
