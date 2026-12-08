export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <main className="grid min-h-screen place-items-center px-4 py-10">
      <div className="w-full max-w-md">
        <div className="mb-8 flex items-center gap-3">
          <div className="grid h-10 w-10 place-items-center rounded-md bg-copper font-[family-name:var(--font-display)] text-sm font-extrabold text-[#1e1410]">TO</div>
          <div>
            <p className="text-lg font-bold leading-tight">TENANT OS</p>
            <p className="text-sm text-muted">POS & manajemen bisnis F&B</p>
          </div>
        </div>
        {children}
      </div>
    </main>
  );
}
