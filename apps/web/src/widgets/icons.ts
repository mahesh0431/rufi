/** The Lucide icon for each SF Symbol a widget may name. */
import { lucideFor, type LucideName } from "@rufi/widgets";
import {
  Activity,
  CalendarDays,
  ChartLine,
  Check,
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  Clock,
  Footprints,
  Heart,
  type LucideIcon,
  MessageCircle,
  Moon,
  Pill,
  Sparkles,
  TestTubeDiagonal,
} from "lucide-react";

const DRAWN: Readonly<Record<LucideName, LucideIcon>> = {
  Activity,
  CalendarDays,
  ChartLine,
  Check,
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  Clock,
  Footprints,
  Heart,
  MessageCircle,
  Moon,
  Pill,
  Sparkles,
  TestTubeDiagonal,
};

/** The ones the iPhone draws solid, and that stay readable when filled. */
const SOLID: readonly LucideName[] = ["Heart", "MessageCircle", "Moon"];

export function iconFor(
  symbol: string,
): { Icon: LucideIcon; solid: boolean } | null {
  const name = lucideFor(symbol);
  return name ? { Icon: DRAWN[name], solid: SOLID.includes(name) } : null;
}
