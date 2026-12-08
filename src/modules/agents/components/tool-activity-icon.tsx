import { Eye, Globe2, Search, SquarePen, Terminal, Wrench } from "lucide-react";

export function ToolActivityIcon({ title, className }: { title?: string; className?: string }) {
  switch (title) {
    case "grep":
    case "find":
      return <Search className={className} />;
    case "web_search":
    case "web_open":
      return <Globe2 className={className} />;
    case "read":
    case "ls":
      return <Eye className={className} />;
    case "write":
    case "edit":
      return <SquarePen className={className} />;
    case "bash":
      return <Terminal className={className} />;
    default:
      return <Wrench className={className} />;
  }
}
