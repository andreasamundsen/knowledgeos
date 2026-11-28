import type { LibraryBranchOption } from "./library";

interface BranchSelectProps {
  value: string;
  options: LibraryBranchOption[];
  onChange: (value: string) => void;
  label?: string;
}

export function BranchSelect({
  value,
  options,
  onChange,
  label = "New under",
}: BranchSelectProps) {
  const selected = options.find((option) => option.id === value);
  const title = selected
    ? `New items will be placed in ${selected.path.join(" › ")}`
    : "New items will be placed at the library root";

  return (
    <label className="branch-select" title={title}>
      <span className="branch-select-label">{label}</span>
      <span className="branch-select-control">
        <select
          value={value}
          onChange={(event) => onChange(event.target.value)}
          aria-label={label}
        >
          <option value="">Library root</option>
          {options.map((option) => (
            <option
              key={option.id}
              value={option.id}
              title={option.path.join(" › ")}
            >
              {`${"\u00a0\u00a0".repeat(option.depth)}${option.label}`}
            </option>
          ))}
        </select>
      </span>
    </label>
  );
}
