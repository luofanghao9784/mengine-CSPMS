// 沿用岚云 usePopup 的定位规则，优先贴在触发器下方，空间不够时向上展开。
function popupPlacement(rect, width, height) {
  const { windowWidth, windowHeight } = wx.getWindowInfo()
  const below = windowHeight - rect.bottom - 14
  const above = rect.top - 14
  const flip = below < height && above > below
  const panelWidth = Math.min(width, windowWidth - 16)
  const left = Math.max(8, Math.min(rect.left, windowWidth - panelWidth - 8))
  const edge = flip ? 'bottom:' + (windowHeight - rect.top + 6) : 'top:' + (rect.bottom + 6)
  return {
    position: 'left:' + left + 'px;width:' + panelWidth + 'px;' + edge + 'px',
    maxHeight: Math.min(height, flip ? above : below),
    windowWidth,
  }
}
module.exports = { popupPlacement }
