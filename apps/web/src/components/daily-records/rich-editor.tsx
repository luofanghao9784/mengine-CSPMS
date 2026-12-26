import { useEffect, useRef } from "react"
import { EditorContent, useEditor, useEditorState, type JSONContent } from "@tiptap/react"
import StarterKit from "@tiptap/starter-kit"
import { Bold, Italic, Underline, Strikethrough, RemoveFormatting, Undo2, Redo2 } from "lucide-react"
import { textParts, type RichFieldProps, type TextRange } from "./rich-field"

const marks = ["bold", "italic", "underline", "strike"] as const
const extensions = [StarterKit.configure({
  blockquote: false, bulletList: false, orderedList: false, listItem: false, listKeymap: false,
  code: false, codeBlock: false, heading: false, horizontalRule: false, link: false, trailingNode: false,
})]

function documentFrom(value: string, ranges?: TextRange[]): JSONContent {
  const paragraphs: JSONContent[] = []
  let content: JSONContent[] = []
  for (const { text, style } of textParts(value, ranges)) {
    const styles = marks.filter((type) => style?.[type]).map((type) => ({ type }))
    text.split("\n").forEach((line, index) => {
      if (index) {
        paragraphs.push({ type: "paragraph", content })
        content = []
      }
      if (line) content.push({ type: "text", text: line, marks: styles })
    })
  }
  return { type: "doc", content: [...paragraphs, { type: "paragraph", content }] }
}

function readDocument(doc: JSONContent) {
  let text = ""
  const ranges: TextRange[] = []
  doc.content?.forEach((paragraph, index) => {
    if (index) text += "\n"
    for (const node of paragraph.content ?? []) {
      const from = text.length
      text += node.type === "hardBreak" ? "\n" : node.text ?? ""
      if (!node.marks?.length) continue
      const range: TextRange = { from, to: text.length }
      for (const type of marks) {
        if (node.marks.some((mark) => mark.type === type)) range[type] = true
      }
      ranges.push(range)
    }
  })
  return { text, ranges }
}

export default function RichEditor({ id, label, readOnly, value, ranges, onChange, invalid, required, maxLength }: RichFieldProps) {
  const lastValue = useRef(value)
  const editor = useEditor({
    extensions,
    editable: !readOnly,
    content: documentFrom(value, ranges),
    editorProps: {
      attributes: {
        id, role: "textbox", "aria-multiline": "true", "aria-label": label,
        "aria-required": String(Boolean(required)),
        "aria-invalid": String(Boolean(invalid)),
        class: "min-h-24 whitespace-pre-wrap break-words p-3 text-sm leading-6 outline-none",
      },
    },
    onUpdate: ({ editor }) => {
      const next = readDocument(editor.getJSON())
      lastValue.current = next.text
      onChange(next.text, next.ranges)
    },
  })
  useEffect(() => {
    if (editor && editor.isEditable === readOnly) editor.setEditable(!readOnly, false)
    if (editor && lastValue.current !== value) {
      lastValue.current = value
      editor.commands.setContent(documentFrom(value, ranges), { emitUpdate: false })
    }
  }, [editor, readOnly, value, ranges])
  const active = useEditorState({
    editor,
    selector: ({ editor }) => marks.filter((type) => editor?.isActive(type)),
  })
  if (!editor) return null
  const controls = [
    { label: "加粗", icon: Bold, mark: "bold", run: () => editor.chain().focus().toggleBold().run() },
    { label: "斜体", icon: Italic, mark: "italic", run: () => editor.chain().focus().toggleItalic().run() },
    { label: "下划线", icon: Underline, mark: "underline", run: () => editor.chain().focus().toggleUnderline().run() },
    { label: "删除线", icon: Strikethrough, mark: "strike", run: () => editor.chain().focus().toggleStrike().run() },
    { label: "清除格式", icon: RemoveFormatting, run: () => editor.chain().focus().unsetBold().unsetItalic().unsetUnderline().unsetStrike().run() },
    { label: "撤销", icon: Undo2, run: () => editor.chain().focus().undo().run() },
    { label: "重做", icon: Redo2, run: () => editor.chain().focus().redo().run() },
  ] as const
  return (
    <div
      className="cspms-editor rounded-md border bg-background aria-invalid:border-destructive"
      aria-invalid={invalid}
      tabIndex={invalid ? -1 : undefined}
      onFocus={(event) => {
        // 表单定位到错误边框时，把输入光标交给正文。
        if (event.target === event.currentTarget) editor.view.focus()
      }}
    >
      {!readOnly && (
        <div role="group" aria-label={`${label}格式`} className="flex flex-wrap gap-1 border-b bg-muted/40 p-1">
          {controls.map((control) => (
            <button key={control.label} type="button" data-hint={control.label} aria-label={control.label}
              aria-pressed={"mark" in control ? active?.includes(control.mark) : undefined}
              className="rounded p-1 hover:bg-muted aria-pressed:bg-primary aria-pressed:text-primary-foreground"
              onMouseDown={(event) => event.preventDefault()} onClick={control.run}>
              <control.icon size={16} />
            </button>
          ))}
        </div>
      )}
      <EditorContent editor={editor} />
      {maxLength && value.length > maxLength && (
        <p className="px-3 pb-2 ly-footnote text-destructive">正文不能超过 {maxLength} 个字符</p>
      )}
    </div>
  )
}
