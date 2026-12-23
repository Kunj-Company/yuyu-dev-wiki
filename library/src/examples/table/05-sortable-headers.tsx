import { useState } from "react";
import { ArrowDown } from "lucide-react";
import { Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";
import { cn } from "@/lib/cn";

export const meta = {
  title: "Sortable headers",
  description: "The header holds the control and carries aria-sort. Yuyu's organisation analytics table sorts on the server with links (?sort=); this demo sorts in the browser.",
  layout: "stack",
};

type Row = { title: string; going: number; turnout: number };
type Sort = "going" | "turnout";

const rows: Row[] = [
  { title: "Monsoon meetup", going: 84, turnout: 71 },
  { title: "Design Sundays #12", going: 42, turnout: 88 },
  { title: "Robotics open day", going: 130, turnout: 64 },
];

function SortHeader({ sort, current, label, onSort }: { sort: Sort; current: Sort; label: string; onSort: (sort: Sort) => void }) {
  const active = sort === current;
  return (
    <TH className="text-right" aria-sort={active ? "descending" : "none"}>
      <button type="button" onClick={() => onSort(sort)} className={cn("inline-flex items-center gap-1 underline-offset-4 hover:underline", active && "text-ink")}>
        {label}
        {active ? <ArrowDown aria-hidden className="size-3.5" /> : null}
      </button>
    </TH>
  );
}

export default function SortableHeaders() {
  const [sort, setSort] = useState<Sort>("going");
  const sorted = [...rows].sort((a, b) => b[sort] - a[sort]);
  return (
    <Table label="Every event">
      <THead>
        <tr>
          <TH>Event</TH>
          <SortHeader sort="going" current={sort} label="Going" onSort={setSort} />
          <SortHeader sort="turnout" current={sort} label="Turnout" onSort={setSort} />
        </tr>
      </THead>
      <TBody>
        {sorted.map((row) => (
          <TR key={row.title}>
            <TD className="font-semibold">{row.title}</TD>
            <TD className="text-right tabular-nums">{row.going}</TD>
            <TD className="text-right tabular-nums">{row.turnout}%</TD>
          </TR>
        ))}
      </TBody>
    </Table>
  );
}
