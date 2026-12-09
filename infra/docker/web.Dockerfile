FROM node:22-alpine AS base
WORKDIR /app

COPY package.json ./
COPY packages/shared-schemas ./packages/shared-schemas
COPY apps/web/package.json ./apps/web/

RUN npm install --workspace=apps/web --workspace=packages/shared-schemas

COPY apps/web ./apps/web
RUN npm --workspace=apps/web run build

EXPOSE 3000
CMD ["npm", "--workspace=apps/web", "run", "start"]
