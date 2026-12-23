interface ChartPoint {
  label: string;
  count: number;
}

export function SvgBarChart({
  title,
  data,
  color = '#10b981',
  emptyText = 'No data in selected range',
}: {
  title: string;
  data: ChartPoint[];
  color?: string;
  emptyText?: string;
}) {
  const max = Math.max(1, ...data.map((d) => d.count));
  const hasAny = data.some((d) => d.count > 0);

  return (
    <div className="kb-card p-4">
      <div className="mb-3 flex items-center justify-between">
        <h3 className="text-sm font-bold text-white">{title}</h3>
        <span className="text-xs text-slate-400 tabular-nums">
          Total {data.reduce((s, d) => s + d.count, 0)}
        </span>
      </div>
      {!hasAny ? (
        <p className="flex h-36 items-center justify-center rounded-xl border border-dashed border-[#244335] text-xs text-slate-400">
          {emptyText}
        </p>
      ) : (
        <div>
          <svg
            viewBox={`0 0 ${Math.max(120, data.length * 10)} 110`}
            className="h-36 w-full"
            role="img"
            aria-label={title}
            preserveAspectRatio="none"
          >
            {data.map((d, idx) => {
              const barH = Math.max(2, (d.count / max) * 90);
              const x = idx * 10 + 1;
              const y = 98 - barH;
              return (
                <rect
                  key={`${d.label}-${idx}`}
                  x={x}
                  y={y}
                  width="7.5"
                  height={barH}
                  rx="2"
                  fill={d.count > 0 ? color : '#1a3026'}
                >
                  <title>{`${d.label}: ${d.count}`}</title>
                </rect>
              );
            })}
          </svg>
          <div className="mt-1 flex justify-between text-[10px] text-slate-500 tabular-nums">
            <span>{data[0]?.label}</span>
            <span>{data[Math.floor(data.length / 2)]?.label}</span>
            <span>{data[data.length - 1]?.label}</span>
          </div>
        </div>
      )}
    </div>
  );
}
