import "dotenv/config";

import { prisma } from "../src/lib/prisma.js";
import { hashPassword } from "../src/lib/auth.js";

const main = async (): Promise<void> => {
  const email = "rider.location.test@example.com";
//   const passwordHash = await hashPassword("RiderTest@123");
const password = process.env.TEST_RIDER_PASSWORD;

if (!password) {
  throw new Error("TEST_RIDER_PASSWORD is required");
}

const passwordHash = await hashPassword(password);
  const user = await prisma.user.upsert({
    where: { email },
    update: {
      name: "Tomato Test Rider",
      passwordHash,
      role: "RIDER",
      isActive: true,
    },
    create: {
      name: "Tomato Test Rider",
      email,
      passwordHash,
      role: "RIDER",
    },
    select: {
      id: true,
      email: true,
    },
  });

  const rider = await prisma.rider.upsert({
    where: { userId: user.id },
    update: {
      status: "OFFLINE",
      capacity: 2,
      activeOrderCount: 0,
    },
    create: {
      userId: user.id,
      status: "OFFLINE",
      capacity: 2,
      activeOrderCount: 0,
    },
    select: {
      id: true,
      status: true,
      capacity: true,
    },
  });

  console.log("Test rider created successfully");
  console.log("Email:", user.email);
  console.log("User ID:", user.id);
  console.log("Rider ID:", rider.id);
  console.log("Status:", rider.status);
  console.log("Capacity:", rider.capacity);
};

main()
  .catch((error: unknown) => {
    console.error("Test rider creation failed:", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });