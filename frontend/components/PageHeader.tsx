/** Title, one line of explanation and the page's own controls: the same place and size on every console page. */
export default function PageHeader({ title, subtitle, children }: { title: string; subtitle: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-4">
      <div className="min-w-0">
        <h1 className="text-[26px] font-semibold leading-[34px] sm:text-[28px]">{title}</h1>
        <p className="mt-1.5 text-[13px] leading-5 text-ui-muted">{subtitle}</p>
      </div>
      {children}
    </div>
  );
}
