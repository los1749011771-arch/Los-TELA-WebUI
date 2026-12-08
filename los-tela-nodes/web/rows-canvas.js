// ComfyUI 的 DynamicGroup（多行控件）只在 Nodes 2.0（Vue 节点）里渲染：
// 行控件和“添加”按钮的 surfaces.canvas 都是 'never'，经典画布只显示一句提示。
// 这里把本包三个行节点（LoRA 堆叠 / 镜头 / RefMod 加载）的行控件放回经典画布，
// 并补两个画布可见的按钮来增删行。Nodes 2.0 下的行为不变。

import { app } from '../../scripts/app.js'

const GROUPS = {
  TelaWebUILoraStack: 'loras',
  TelaWebUIShot: 'shots',
  TelaWebUIRefModLoader: 'refmods',
}

const INSTALLED = '__telaCanvasRows'

function setCanvasSurface(widget, tier) {
  const options = widget.options ?? (widget.options = {})
  options.surfaces = {
    canvas: tier,
    vueNode: 'shown',
    panel: 'shown',
    ...(options.surfaces ?? {}),
    canvas: tier,
  }
  widget.options = options
  if (widget.visibility?.surfaces) widget.visibility.surfaces.canvas = tier
}

function rowsOf(node, group) {
  return (node.widgets ?? []).filter(
    (widget) =>
      widget.type === 'dynamic_group_row' &&
      widget.name.startsWith(`${group}.`),
  )
}

function buttonsOf(node, group) {
  return {
    add: node.widgets?.find((widget) => widget.name === `${group}.$canvas_add`),
    remove: node.widgets?.find((widget) => widget.name === `${group}.$canvas_remove`),
  }
}

function applyCanvasRows(node, group) {
  for (const widget of node.widgets ?? []) {
    if (!widget.name.startsWith(`${group}.`)) continue
    if (widget.name.startsWith(`${group}.$canvas`)) continue
    // 行标题控件在经典画布上没有绘制实现；字段控件自带“第 N 行 · 字段名”标签。
    const hiddenOnCanvas =
      widget.type === 'dynamic_group_row' ||
      widget.name === `${group}.$notice` ||
      widget.name === `${group}.$add`
    setCanvasSurface(widget, hiddenOnCanvas ? 'never' : 'shown')
  }
}

function refresh(node, group, controller) {
  applyCanvasRows(node, group)
  const { add, remove } = buttonsOf(node, group)
  const min = controller.options?.min ?? 1
  const max = controller.options?.max ?? 20
  const count = rowsOf(node, group).length
  if (add) add.disabled = count >= max
  if (remove) remove.disabled = count <= min
  node.setSize([node.size[0], node.computeSize([...node.size])[1]])
  node.setDirtyCanvas(true, true)
}

function changeRows(node, group, controller, count) {
  const min = controller.options?.min ?? 1
  const max = controller.options?.max ?? 20
  const target = Math.max(min, Math.min(max, count))
  const graph = node.graph
  graph?.beforeChange?.()
  graph?.canvasAction?.((canvas) => canvas.emitBeforeChange?.())
  try {
    controller.value = target
    refresh(node, group, controller)
  } finally {
    graph?.afterChange?.()
    graph?.canvasAction?.((canvas) => canvas.emitAfterChange?.())
    node.setDirtyCanvas(true, true)
  }
}

function addButtons(node, group) {
  if (node.widgets?.some((widget) => widget.name === `${group}.$canvas_add`)) return
  const make = (suffix, label, delta) =>
    node.addCustomWidget({
      name: `${group}.${suffix}`,
      type: 'button',
      label,
      value: undefined,
      y: 0,
      serialize: false,
      options: {
        serialize: false,
        socketless: true,
        surfaces: { canvas: 'shown', vueNode: 'never', panel: 'never' },
      },
      callback: () => {
        const controller = node.widgets?.find((widget) => widget.name === group)
        if (controller) changeRows(node, group, controller, rowsOf(node, group).length + delta)
      },
    })
  make('$canvas_add', '＋ 添加一行', 1)
  make('$canvas_remove', '－ 删除最后一行', -1)
}

function install(node) {
  const group = GROUPS[node.comfyClass ?? node.type]
  if (!group || node[INSTALLED]) return
  const controller = node.widgets?.find((widget) => widget.name === group)
  if (!controller) return
  node[INSTALLED] = true

  addButtons(node, group)
  refresh(node, group, controller)

  const configure = node.configure
  node.configure = function (...args) {
    const result = configure?.apply(this, args)
    refresh(node, group, controller)
    return result
  }
}

app.registerExtension({
  name: 'los.tela.canvasRows',
  nodeCreated: install,
  loadedGraphNode: install,
})
