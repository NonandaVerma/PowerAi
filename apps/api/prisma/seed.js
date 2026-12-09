import dotenv from 'dotenv';
import { PrismaClient } from '@prisma/client';
import { AGENT_CATALOG } from '@powerai/shared-schemas';

dotenv.config({ path: '../../.env' });
dotenv.config();

const prisma = new PrismaClient();

async function main() {
  for (const agent of AGENT_CATALOG) {
    await prisma.agentDefinition.upsert({
      where: { key: agent.key },
      update: {
        name: agent.name,
        description: agent.role,
        allowedTools: agent.tools,
        defaultModelTier: agent.tier,
        isActive: true,
      },
      create: {
        key: agent.key,
        name: agent.name,
        description: agent.role,
        allowedTools: agent.tools,
        defaultModelTier: agent.tier,
        isActive: true,
      },
    });
  }
  console.log(`Seeded ${AGENT_CATALOG.length} agent definitions.`);
}

main()
  .catch((err) => {
    console.error('Seed error:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
