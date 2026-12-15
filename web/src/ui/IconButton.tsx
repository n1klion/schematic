import type { ComponentProps } from "react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

interface Props extends Omit<ComponentProps<typeof Button>, "size" | "title" | "aria-label"> {
  /** The accessible name; also shown in the tooltip unless `tip` is given. */
  label: string;
  /** Tooltip text when it differs from the accessible name (a longer explanation). */
  tip?: string;
  /** Toggle state; sets `aria-pressed` and a highlighted look. */
  pressed?: boolean;
}

/** An icon-only button with a tooltip. */
export function IconButton({ label, tip, pressed, variant = "ghost", className, children, ...rest }: Props) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant={variant}
          size="icon-sm"
          aria-label={label}
          aria-pressed={pressed}
          className={cn("relative", pressed && "bg-accent text-accent-foreground", className)}
          {...rest}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{tip ?? label}</TooltipContent>
    </Tooltip>
  );
}
