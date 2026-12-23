import { Button } from "@/components/ui/button";

export const meta = {
  title: "Long labels",
  description: "fullWidth and lg buttons wrap a long label inside the button and become a rounded rectangle. Other buttons stay on one line unless you pass wrap.",
  layout: "stack",
};

export default function LongLabels() {
  return (
    <div className="flex max-w-xs flex-col gap-3">
      <Button variant="accent" fullWidth>
        Register on the Kochi Community Makers Festival 2027 page
      </Button>
      <Button variant="primary" size="lg">
        Continue to the volunteer briefing for every station
      </Button>
      <Button variant="secondary" wrap>
        A medium button that opts in with wrap
      </Button>
    </div>
  );
}
