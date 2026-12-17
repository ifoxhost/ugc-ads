import { Link } from "react-router-dom";
import { FlaskConical } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useRenderLabAccess, type LabHandoff } from "./useRenderLab";

/** Secondary action that carries the current direction, aspect and references into the Render Lab. Renders nothing for anyone but the owner. */
export default function RenderLabLink({ prompt, aspect, references, characterId }: LabHandoff) {
  const { allowed } = useRenderLabAccess();
  if (!allowed) return null;
  const renderLab: LabHandoff = { prompt, aspect, references: (references || []).filter(Boolean), characterId: characterId || null };
  return <Button asChild variant="ghost"><Link to="/render-lab" state={{ renderLab }}><FlaskConical className="mr-2 h-4 w-4" />Open in Render Lab</Link></Button>;
}
