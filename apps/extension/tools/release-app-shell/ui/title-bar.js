;(() => {
  const paths = {
    cloud:
      'M0 9h24c5 0 5-5 1-5-3 0-3 3 0 3 M14 13h14c5 0 6-5 10-5h4 M27 4c4-4 10-1 9 2 M32 14c4 4 10 1 10-2 0-2-3-2-3 0 M42 8l4-4 4 4-4 4z',
    switch: 'M3 7h17l-4-4M21 17H4l4 4',
    down: 'm5 9 7 7 7-7',
    minimize: 'M4 17h16',
    maximize: 'M4 4h16v16H4z',
    restore: 'M4 8h12v12H4z M8 8V4h12v12h-4',
    close: 'M5 5l14 14M19 5 5 19',
  }

  class ShellIcon extends HTMLElement {
    static get observedAttributes() {
      return ['name']
    }

    attributeChangedCallback() {
      const name = this.getAttribute('name')
      const path = paths[name]
      const viewBox = name === 'cloud' ? '0 0 52 18' : '0 0 24 24'
      this.setAttribute('aria-hidden', 'true')
      this.innerHTML = path
        ? `<svg viewBox="${viewBox}" fill="none" stroke="currentColor"
            stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="${path}" />
          </svg>`
        : ''
    }
  }

  class TitleBar extends HTMLElement {
    static get observedAttributes() {
      return ['maximized']
    }

    connectedCallback() {
      if (this.childElementCount) return
      this.innerHTML = `
        <button id="setting" type="button" aria-haspopup="menu" title="切换大区及更多设置">
          <sgs-icon name="switch"></sgs-icon>
          切换大区
          <sgs-icon name="down"></sgs-icon>
        </button>
        <div class="shell-title">
          <sgs-icon name="cloud"></sgs-icon>
          <span id="WDVerSion">三国杀</span>
          <sgs-icon name="cloud"></sgs-icon>
        </div>
        <div class="window-controls">
          <button id="min" type="button" aria-label="最小化" title="最小化">
            <sgs-icon name="minimize"></sgs-icon>
          </button>
          <button id="max" type="button">
            <sgs-icon></sgs-icon>
          </button>
          <button id="close" type="button" aria-label="关闭" title="关闭">
            <sgs-icon name="close"></sgs-icon>
          </button>
        </div>
      `
      this.updateMaximizeButton()
    }

    attributeChangedCallback() {
      this.updateMaximizeButton()
    }

    updateMaximizeButton() {
      const button = this.querySelector('#max')
      if (!button) return
      const maximized = this.hasAttribute('maximized')
      button.title = maximized ? '还原' : '最大化'
      button.setAttribute('aria-label', button.title)
      button
        .querySelector('sgs-icon')
        .setAttribute('name', maximized ? 'restore' : 'maximize')
    }
  }

  customElements.define('sgs-icon', ShellIcon)
  customElements.define('sgs-title-bar', TitleBar)
})()
