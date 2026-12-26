App({
  onThemeChange({ theme }) {
    getCurrentPages().forEach((page) => {
      page.setData({ theme })
      const dock = page.getTabBar && page.getTabBar()
      if (dock) dock.setData({ theme })
    })
  },
  onShow() {
    const pages = getCurrentPages()
    if (pages.length) require('./lib/session').resume(pages[pages.length - 1])
  },
})
