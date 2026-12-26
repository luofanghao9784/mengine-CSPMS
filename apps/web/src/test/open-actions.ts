import { fireEvent, screen, within } from "@testing-library/react"

export function openActions(scope = within(document.body), name = "更多操作") {
  fireEvent.click(scope.getByRole("button", { name }))
  return within(screen.getByRole("dialog", { name }))
}
