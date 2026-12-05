import Link from "next/link";

export default function NotFound() {
  return (
    <div className="mx-auto max-w-md py-24 text-center">
      <h1 className="text-[20px] font-semibold">Stock not found</h1>
      <p className="mt-2 text-[14px] text-muted">We only have pages for stocks held by indexed pies or covered by the research engine.</p>
      <Link href="/stocks" className="mt-6 inline-block rounded-full bg-accent px-5 py-2.5 text-[14px] font-semibold text-white">
        Browse stocks
      </Link>
    </div>
  );
}
