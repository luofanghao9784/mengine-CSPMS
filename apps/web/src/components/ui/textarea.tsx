import { TextArea } from "@lanyun/ui"
import * as React from "react"
import { cn } from "cn"

function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return <TextArea data-slot="textarea" className={cn("min-h-16 w-full", className)} {...props} />
}

export { Textarea }
