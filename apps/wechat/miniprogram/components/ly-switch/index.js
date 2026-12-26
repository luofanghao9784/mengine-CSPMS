Component({
  properties: { label: String, checked: Boolean, disabled: Boolean },
  methods: {
    toggle() {
      if (!this.data.disabled) this.triggerEvent('change', { value: !this.data.checked })
    },
  },
})
