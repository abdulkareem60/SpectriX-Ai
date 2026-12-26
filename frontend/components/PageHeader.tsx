/**
 * Title, an optional short note (only what the operator needs, such as the time zone) and the page's own controls:
 * the same place and size on every console page.
 */
export default function PageHeader({ title, subtitle, children }: { title: string; subtitle?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
      <div className="min-w-0">
        <h1 className="text-[22px] font-semibold leading-8 sm:text-[26px]">{title}</h1>
        {subtitle && <p className="mt-1 text-xs leading-5 text-ui-muted">{subtitle}</p>}
      </div>
      {children}
    </div>
  );
}
