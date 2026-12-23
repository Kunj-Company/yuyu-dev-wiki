import { Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";

export const meta = {
  title: "Grouped rows",
  description: 'Each group is its own TBody, opened by a TH with scope="colgroup" that spans every column. Super admin → Adoption uses this layout.',
  layout: "stack",
};

const groups = [
  { name: "Registration", rows: [["Approval required", 12, "48%"], ["Team registration", 9, "36%"]] },
  { name: "On the day", rows: [["Door station", 6, "24%"], ["Custom check-in lists", 4, "16%"]] },
] as const;

export default function GroupedRows() {
  return (
    <Table label="Feature adoption">
      <THead>
        <tr>
          <TH>Feature</TH>
          <TH className="text-right">Organisations</TH>
          <TH className="text-right">Share</TH>
        </tr>
      </THead>
      {groups.map((group) => (
        <TBody key={group.name}>
          <TR>
            <TH scope="colgroup" colSpan={3} className="bg-subtle text-overline text-ink-muted">
              {group.name}
            </TH>
          </TR>
          {group.rows.map(([feature, organisations, share]) => (
            <TR key={feature}>
              <TD className="font-semibold">{feature}</TD>
              <TD className="text-right tabular-nums">{organisations}</TD>
              <TD className="text-right tabular-nums">{share}</TD>
            </TR>
          ))}
        </TBody>
      ))}
    </Table>
  );
}
