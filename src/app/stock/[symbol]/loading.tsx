export default function Loading() {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Loading stock">
      <div className="rounded-[var(--radius-card)] border border-line bg-surface p-6">
        <div className="flex gap-4">
          <div className="skeleton h-14 w-14 rounded-full" />
          <div className="flex-1 space-y-2 pt-1">
            <div className="skeleton h-6 w-1/2 rounded" />
            <div className="skeleton h-4 w-1/3 rounded" />
          </div>
        </div>
        <div className="skeleton mt-6 h-10 w-40 rounded" />
      </div>
      <div className="skeleton h-[340px] rounded-[var(--radius-card)]" />
      <div className="grid gap-4 md:grid-cols-2">
        <div className="skeleton h-[220px] rounded-[var(--radius-card)]" />
        <div className="skeleton h-[220px] rounded-[var(--radius-card)]" />
      </div>
    </div>
  );
}
