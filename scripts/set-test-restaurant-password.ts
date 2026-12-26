
import "dotenv/config";

import { prisma } from "../src/lib/prisma.js";
import { hashPassword } from "../src/lib/auth.js";

const main = async (): Promise<void> => {
  const email = "restaurant.test@example.com";

  const user = await prisma.user.findUnique({
    where: { email },
    select: {
      id: true,
      role: true,
    },
  });

  if (!user || user.role !== "RESTAURANT") {
    throw new Error("Test restaurant owner not found");
  }
const password = process.env.TEST_RESTAURANT_PASSWORD;

if (!password) {
  throw new Error("TEST_RESTAURANT_PASSWORD is required");
}

const passwordHash = await hashPassword(password);
 

  await prisma.user.update({
    where: { id: user.id },
    data: {
      passwordHash,
      isActive: true,
    },
  });

  console.log("Test restaurant login prepared");
  console.log("Email:", email);
  console.log("Role:", user.role);
};

main()
  .catch((error: unknown) => {
    console.error("Setup failed:", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
