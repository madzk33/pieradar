import type { Metadata } from "next";
import { Suspense } from "react";
import { AllocateApp } from "@/components/allocate/allocate-app";

export const metadata: Metadata = { title: "Allocate" };

export default function Page() {
  return (
    <Suspense>
      <AllocateApp />
    </Suspense>
  );
}
