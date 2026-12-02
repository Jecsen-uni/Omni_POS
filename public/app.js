const root = document.querySelector('#app')
const receiptDialog = document.querySelector('#receipt-dialog')
const receiptContent = document.querySelector('#receipt-content')
const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const roleLabels = { customer: 'Customer', employee: 'Employee', owner: 'Owner' }
const navigation = {
  customer: [['shop', 'Shop'], ['history', 'My orders'], ['settings', 'Settings']],
  employee: [['queue', 'Order queue'], ['counter', 'Counter sale'], ['settings', 'Settings']],
  owner: [['report', 'Sales overview'], ['inventory', 'Inventory'], ['team', 'Team'], ['settings', 'Settings']]
}
const pageTitles = {
  shop: ['Shop', 'Browse the catalog and send your order to the store.'],
  history: ['My orders', 'Track orders and open receipts once they are billed.'],
  queue: ['Order queue', 'Review incoming orders and record payment at the counter.'],
  counter: ['Counter sale', 'Create a receipt for a walk-in sale.'],
  report: ['Sales overview', 'Review billed sales and daily revenue in USD.'],
  inventory: ['Inventory', 'Update catalog prices and adjust available stock.'],
  team: ['Team', 'Create employee logins and manage their access.'],
  settings: ['Settings', 'Manage your account and workspace preferences.']
}

let account
let demoEnabled = false
let store = { name: 'Omni POS', receiptFooter: '' }
let page
const cart = new Map()

function node(tag, className, ...children) {
  const element = document.createElement(tag)
  if (className) element.className = className
  element.append(...children)
  return element
}

function button(label, handler, className = '') {
  const control = node('button', className, label)
  control.type = 'button'
  control.addEventListener('click', handler)
  return control
}

function field(label, name, options = {}) {
  const input = Object.assign(node('input'), { name, ...options })
  return { input, label: node('label', 'field', node('span', '', label), input) }
}

function notice() {
  const status = node('p', 'notice')
  status.setAttribute('role', 'status')
  return status
}

function tell(status, message, error = false) {
  status.textContent = message
  status.classList.toggle('error', error)
}

function formAction(form, submit, status, work) {
  submit.type = 'submit'
  form.addEventListener('submit', async (event) => {
    event.preventDefault()
    if (submit.disabled) return
    submit.disabled = true
    tell(status, '')
    try {
      await work(new FormData(form))
    } catch (error) {
      tell(status, error.message, true)
    } finally {
      submit.disabled = false
    }
  })
}

function usd(cents) {
  return money.format(cents / 100)
}

async function request(path, method = 'GET', body, headers = {}) {
  const response = await fetch(`/api${path}`, {
    method,
    headers: body === undefined ? headers : { 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body)
  })
  const data = await response.json()
  if (!response.ok) {
    if (response.status === 401 && account && path !== '/session') {
      sessionEnded()
      loginScreen(false, 'Your session ended. Sign in to continue.')
    }
    throw Object.assign(new Error(data.error ?? 'The request could not be completed.'), { status: response.status })
  }
  return data
}

function brand(name) {
  const title = node('span', 'brand-title', name)
  title.id = 'store-brand'
  const mark = node('span', 'brand-mark', 'O')
  mark.setAttribute('aria-hidden', 'true')
  return node('div', 'brand', mark, title)
}

function sessionEnded() {
  account = undefined
  store = { name: 'Omni POS', receiptFooter: '' }
  cart.clear()
  if (receiptDialog.open) receiptDialog.close()
}

function loginScreen(registering = false, message = '') {
  const email = field('Email address', 'email', { type: 'email', required: true, autocomplete: 'username', maxLength: 254 })
  const password = field('Password', 'password', {
    type: 'password', required: true, autocomplete: registering ? 'new-password' : 'current-password',
    minLength: registering ? 12 : 0, maxLength: 128
  })
  const name = field('Display name', 'displayName', { required: true, autocomplete: 'name', maxLength: 80 })
  const status = notice()
  if (message) tell(status, message)
  const submit = node('button', 'primary', registering ? 'Create account' : 'Sign in')
  const form = node('form', 'form-stack')
  if (registering) form.append(name.label)
  form.append(email.label, password.label, submit, status)
  formAction(form, submit, status, async (fields) => {
    account = await request(registering ? '/register' : '/session', 'POST', Object.fromEntries(fields))
    store = await request('/store')
    renderWorkspace(navigation[account.role][0][0])
  })
  const card = node('section', 'auth-card',
    node('h1', '', registering ? 'Create a customer account' : 'Sign in'),
    form,
    node('div', 'auth-switch',
      node('span', '', registering ? 'Already have an account?' : 'New customer?'),
      button(registering ? 'Sign in' : 'Create an account', () => loginScreen(!registering), 'text-button')
    )
  )
  if (!registering && demoEnabled) {
    const demos = node('div', 'demo-access', node('h2', '', 'Try a demo account'))
    const choices = node('div', 'demo-choices')
    for (const [role, label] of Object.entries(roleLabels)) {
      choices.append(button(label, () => {
        email.input.value = `${role}@omni.test`
        password.input.value = 'OmniDemo2026!'
        submit.focus()
      }))
    }
    demos.append(choices)
    card.append(demos)
  }
  root.className = 'auth-layout'
  root.replaceChildren(node('div', 'auth-content', brand('Omni POS'), card))
  root.removeAttribute('aria-busy')
}

function heading(title, description = '') {
  const block = node('header', 'page-heading', node('h1', '', title))
  if (description) block.append(node('p', 'muted', description))
  return block
}

function panel(title, ...children) {
  return node('section', 'panel', node('h2', '', title), ...children)
}

function empty(text) {
  return node('p', 'empty', text)
}

function badge(label, tone = '') {
  return node('span', `badge ${tone}`, label)
}

async function renderWorkspace(nextPage) {
  page = nextPage
  const nav = node('nav', 'navigation')
  nav.setAttribute('aria-label', 'Workspace')
  for (const [route, label] of navigation[account.role]) {
    const item = button(label, () => void renderWorkspace(route), 'nav-item')
    if (route === page) item.setAttribute('aria-current', 'page')
    nav.append(item)
  }
  const identity = node('strong', '', account.displayName)
  identity.id = 'profile-name'
  const avatar = node('span', 'avatar', account.displayName.slice(0, 1).toUpperCase())
  avatar.id = 'profile-avatar'
  avatar.setAttribute('aria-hidden', 'true')
  const top = node('header', 'topbar', brand(store.name),
    node('div', 'identity', avatar, node('div', 'identity-text', identity, node('span', 'muted', roleLabels[account.role])),
      button('Sign out', async (event) => {
        const control = event.currentTarget
        control.disabled = true
        try {
          await request('/session', 'DELETE')
          sessionEnded()
          loginScreen()
        } catch (error) {
          tell(workspaceStatus, error.message, true)
        } finally {
          control.disabled = false
        }
      })
    )
  )
  const workspaceStatus = notice()
  const content = node('div', 'page-content', empty('Loading…'))
  content.setAttribute('aria-busy', 'true')
  root.className = 'workspace'
  root.replaceChildren(top, node('div', 'workspace-grid', node('aside', 'sidebar', nav),
    node('section', 'workspace-content', heading(...pageTitles[page]), workspaceStatus, content)))
  root.removeAttribute('aria-busy')
  try {
    await pages[page](content)
  } catch (error) {
    const status = notice()
    tell(status, error.message, true)
    content.replaceChildren(status, button('Retry', () => void renderWorkspace(nextPage)))
  } finally {
    content.removeAttribute('aria-busy')
  }
}

function totalLine(totalCents) {
  return node('div', 'total', node('span', '', 'Total'), node('strong', '', usd(totalCents)))
}

async function openReceipt(id) {
  receiptContent.replaceChildren(empty('Loading receipt…'))
  if (!receiptDialog.open) receiptDialog.showModal()
  try {
    const sale = await request(`/sales/${encodeURIComponent(id)}`)
    receiptContent.replaceChildren(
      node('p', 'muted', dateTime.format(new Date(sale.createdAt))),
      node('p', 'receipt-id', sale.id),
      orderLines(sale.items), totalLine(sale.totalCents),
      node('p', 'muted', store.receiptFooter)
    )
  } catch (error) {
    const status = notice()
    tell(status, error.message, true)
    receiptContent.replaceChildren(status)
  }
}

async function catalogPage(content, counter = false) {
  const items = await request('/products')
  const products = new Map(items.map((product) => [product.id, product]))
  for (const id of cart.keys()) {
    if (!products.has(id)) cart.delete(id)
  }
  const attemptSlot = `omni:checkout:${account.id}:${counter ? 'sale' : 'order'}`
  let attempt = JSON.parse(sessionStorage.getItem(attemptSlot) ?? 'null')
  if (attempt) {
    cart.clear()
    for (const { productId, quantity } of attempt.items) {
      if (products.has(productId)) cart.set(productId, quantity)
    }
  }
  const search = field('Find a product', 'search', { type: 'search', placeholder: 'Search by name or SKU', autocomplete: 'off' })
  search.input.setAttribute('aria-label', 'Search products')
  const cards = node('div', 'product-grid')
  const cartLines = node('div', 'cart-lines')
  const status = notice()
  const summary = node('div')
  let submitting = false
  if (attempt) tell(status, 'A previous checkout was interrupted. Retry to check its result.')
  const submit = button(counter ? 'Complete sale' : 'Place order', async () => {
    if (submitting || (!cart.size && !attempt)) return
    attempt ??= { key: crypto.randomUUID(), items: [...cart].map(([productId, quantity]) => ({ productId, quantity })) }
    sessionStorage.setItem(attemptSlot, JSON.stringify(attempt))
    submitting = true
    const navigationButtons = [...root.querySelectorAll('.navigation button, .identity button')]
    for (const control of navigationButtons) control.disabled = true
    tell(status, '')
    refresh()
    try {
      const order = await request(counter ? '/sales' : '/orders', 'POST',
        { items: attempt.items }, { 'Idempotency-Key': attempt.key })
      attempt = null
      sessionStorage.removeItem(attemptSlot)
      cart.clear()
      tell(status, counter ? 'Sale recorded.' : 'Order placed. Track it under My orders.')
      if (counter) {
        if (content.isConnected) void openReceipt(order.id)
      }
    } catch (error) {
      if ([400, 403, 409, 413, 415].includes(error.status)) {
        attempt = null
        sessionStorage.removeItem(attemptSlot)
        tell(status, error.message, true)
      } else {
        tell(status, 'Checkout could not be confirmed. Retry the same checkout to check its result.', true)
      }
    } finally {
      try {
        for (const product of await request('/products')) products.set(product.id, product)
      } catch {
        // Leave the existing catalog and the original order result visible.
      }
      submitting = false
      for (const control of navigationButtons) control.disabled = false
      refresh()
    }
  }, 'primary wide')

  function countButton(id, delta, label, disabled = false) {
    const control = button(label, () => {
      const quantity = (cart.get(id) ?? 0) + delta
      if (quantity > 0) cart.set(id, quantity)
      else cart.delete(id)
      refresh()
      const replacement = [...content.querySelectorAll('button[aria-label]')]
        .find((candidate) => candidate.ariaLabel === control.ariaLabel && !candidate.disabled)
      replacement?.focus()
    })
    control.ariaLabel = `${label} ${products.get(id).name}`
    control.disabled = submitting || Boolean(attempt) || disabled
    return control
  }

  function renderCards() {
    const term = search.input.value.trim().toLowerCase()
    const matches = [...products.values()].filter(({ name, sku }) =>
      name.toLowerCase().includes(term) || sku.toLowerCase().includes(term))
    cards.replaceChildren()
    for (const product of matches) {
      const stock = badge(product.stock ? `${product.stock} in stock` : 'Out of stock', product.stock <= 2 ? 'amber' : 'teal')
      const add = countButton(product.id, 1, 'Add',
        (cart.get(product.id) ?? 0) >= Math.min(product.stock, 999) || (!cart.has(product.id) && cart.size >= 50))
      cards.append(node('article', 'product',
        node('div', 'product-details', node('span', 'sku', product.sku), node('h3', '', product.name), stock),
        node('div', 'product-footer', node('strong', '', usd(product.priceCents)), add)
      ))
    }
    if (!matches.length) cards.append(empty('No products match your search.'))
  }

  function refresh() {
    renderCards()
    cartLines.replaceChildren()
    let total = 0
    for (const [id, quantity] of cart) {
      const product = products.get(id)
      const lineTotal = product.priceCents * quantity
      total += lineTotal
      cartLines.append(node('div', 'cart-line',
        node('div', 'cell-stack', node('strong', '', product.name), node('span', 'muted', usd(lineTotal))),
        node('div', 'quantity', countButton(id, -1, 'Remove one'), node('span', '', String(quantity)),
          countButton(id, 1, 'Add one', quantity >= Math.min(product.stock, 999)))
      ))
    }
    if (!cart.size) cartLines.append(empty('Your cart is empty.'))
    summary.replaceChildren(totalLine(total))
    submit.disabled = submitting || (!cart.size && !attempt)
    submit.textContent = submitting ? 'Submitting…' : attempt ? 'Retry checkout' : counter ? 'Complete sale' : 'Place order'
  }

  search.input.addEventListener('input', renderCards)
  const catalog = node('section', 'catalog', node('div', 'section-toolbar', node('h2', '', 'Products'), search.input), cards)
  const side = node('div', 'stack', panel(counter ? 'Current sale' : 'Current order', cartLines, summary, submit, status))
  if (counter) {
    const lookup = field('Receipt ID', 'receiptId', { required: true, maxLength: 36 })
    const lookupButton = node('button', '', 'Find receipt')
    const lookupStatus = notice()
    const form = node('form', 'form-stack', lookup.label, lookupButton, lookupStatus)
    formAction(form, lookupButton, lookupStatus, (fields) => openReceipt(fields.get('receiptId').trim()))
    side.append(panel('Receipt lookup', form))
  }
  content.replaceChildren(node('div', 'catalog-layout', catalog, side))
  refresh()
}

function orderLines(items) {
  const lines = node('ul', 'order-lines')
  for (const item of items) {
    lines.append(node('li', '', node('span', '', `${item.quantity} × ${item.name}`),
      node('strong', '', usd(item.quantity * item.unitPriceCents))))
  }
  return lines
}

const orderStatuses = {
  pending: ['Pending', 'amber'], accepted: ['Accepted', 'indigo'], billed: ['Billed', 'teal'], cancelled: ['Cancelled', '']
}

async function ordersPage(content, employee = false) {
  const select = node('select')
  select.setAttribute('aria-label', 'Filter orders')
  const filters = {
    ...(employee ? { open: 'Open orders' } : {}),
    all: 'All orders', pending: 'Pending', accepted: 'Accepted', billed: 'Billed', cancelled: 'Cancelled'
  }
  for (const [value, label] of Object.entries(filters)) select.add(new Option(label, value))
  const status = notice()
  const list = node('div', 'stack')
  let updating = false
  let loading = false
  let cursors = [null]
  let nextCursor
  const previous = button('Previous', () => void reload(cursors.slice(0, -1)))
  const next = button('Next', () => void reload([...cursors, nextCursor]))
  const reloadButton = button('Refresh', () => void reload(cursors))
  const pager = node('div', 'actions', previous, next)
  pager.setAttribute('aria-label', 'Order pages')
  async function reload(target = cursors) {
    if (loading) return
    loading = true
    for (const control of [select, previous, next, reloadButton]) control.disabled = true
    tell(status, '')
    try {
      const query = new URLSearchParams({ status: select.value })
      if (target.at(-1)) query.set('after', target.at(-1))
      const result = await request(`/orders?${query}`)
      cursors = target
      nextCursor = result.nextCursor
      draw(result.orders)
    } catch (error) {
      tell(status, error.message, true)
    } finally {
      loading = false
      select.disabled = reloadButton.disabled = false
      previous.disabled = cursors.length === 1
      next.disabled = !nextCursor
    }
  }
  function draw(orders) {
    list.replaceChildren()
    for (const order of orders) {
      const date = dateTime.format(new Date(order.createdAt))
      const actions = node('div', 'actions')
      if (order.receiptId) actions.append(button('View receipt', () => void openReceipt(order.receiptId)))
      if (employee && ['pending', 'accepted'].includes(order.status)) {
        const primary = order.status === 'pending' ? ['Accept order', 'accept'] : ['Bill order', 'bill']
        for (const [label, action] of [primary, ['Cancel order', 'cancel']]) {
          const control = button(label, async (event) => {
            if (updating || loading) return
            updating = true
            const active = event.currentTarget
            active.disabled = true
            tell(status, '')
            try {
              await request(`/orders/${order.id}`, 'PATCH', { action })
              await reload()
              tell(status, action === 'bill' ? 'Order billed and receipt saved.' : `Order ${action === 'accept' ? 'accepted' : 'cancelled'}.`)
            } catch (error) {
              tell(status, error.message, true)
            } finally {
              updating = false
              active.disabled = false
            }
          }, action === 'cancel' ? '' : 'primary')
          actions.append(control)
        }
      }
      const title = employee ? order.customerName : `Order #${order.id.slice(0, 8).toUpperCase()}`
      list.append(node('article', 'panel order-card',
        node('div', 'section-toolbar', node('div', 'cell-stack', node('h2', '', title), node('span', 'muted', date)),
          badge(...orderStatuses[order.status])),
        orderLines(order.items), totalLine(order.totalCents), actions
      ))
    }
    if (!orders.length) list.append(panel('No orders match this view', empty(employee ? 'Refresh to check for new orders.' : 'Choose All orders to see your full history.')))
  }
  select.addEventListener('change', () => void reload([null]))
  const toolbar = node('div', 'section-toolbar order-toolbar', select, reloadButton)
  content.replaceChildren(toolbar, status, list, pager)
  await reload()
}

async function reportPage(content) {
  const period = node('select')
  period.setAttribute('aria-label', 'Reporting period')
  for (const days of [7, 30, 90]) period.add(new Option(`Last ${days} days`, days))
  period.value = '30'
  const summary = node('div', 'metric-grid')
  const daily = node('div')
  const status = notice()
  async function loadReport() {
    period.disabled = true
    tell(status, '')
    try {
      const report = await request(`/reports/sales?days=${period.value}`)
      summary.replaceChildren(
        metric('Gross sales', usd(report.grossCents)),
        metric('Receipts', String(report.receipts)),
        metric('Average sale', usd(report.averageCents))
      )
      daily.replaceChildren(report.daily.length ? dataTable(
        ['Date (UTC)', 'Receipts', 'Gross sales'],
        report.daily.map((day) => [day.day, String(day.receipts), usd(day.grossCents)])
      ) : empty('There are no billed sales in this period.'))
    } catch (error) {
      tell(status, error.message, true)
    } finally {
      period.disabled = false
    }
  }
  period.addEventListener('change', () => void loadReport())
  content.replaceChildren(node('div', 'section-toolbar report-toolbar', period), status, summary, panel('Daily sales', daily))
  await loadReport()
}

function metric(label, value) {
  return node('section', 'panel metric', node('h2', '', label), node('strong', '', value))
}

function dataTable(columns, rows) {
  const headings = columns.map((column) => Object.assign(node('th', '', column), { scope: 'col' }))
  const body = node('tbody')
  for (const values of rows) body.append(node('tr', '', ...values.map((value) => node('td', '', value))))
  return node('div', 'table-scroll', node('table', '', node('thead', '', node('tr', '', ...headings)), body))
}

async function inventoryPage(content) {
  const products = await request('/products')
  const status = notice()
  const grid = node('div', 'product-grid inventory-grid')
  for (const product of products) {
    const price = field('Price (USD)', 'price', { type: 'number', min: '0', max: '21474836.47', step: '0.01', required: true, value: (product.priceCents / 100).toFixed(2) })
    const stock = field('Stock adjustment', 'stock', { type: 'number', step: '1', required: true, placeholder: 'e.g. 5 or -2' })
    const stockLabel = node('span', 'badge teal', `${product.stock} in stock`)
    const savePrice = node('button', '', 'Save price')
    const saveStock = node('button', '', 'Adjust stock')
    const priceStatus = notice()
    const stockStatus = notice()
    const priceForm = node('form', 'form-stack', price.label, savePrice, priceStatus)
    const stockForm = node('form', 'form-stack', stock.label, saveStock, stockStatus)
    let version = product.priceVersion
    formAction(priceForm, savePrice, priceStatus, async (fields) => {
      const updated = await request(`/products/${product.id}`, 'PATCH', {
        priceCents: Math.round(Number(fields.get('price')) * 100), priceVersion: version
      })
      version = updated.priceVersion
      price.input.value = (updated.priceCents / 100).toFixed(2)
      tell(priceStatus, 'Price updated.')
    })
    formAction(stockForm, saveStock, stockStatus, async (fields) => {
      const updated = await request(`/products/${product.id}`, 'PATCH', {
        stockDelta: Number(fields.get('stock'))
      })
      stockLabel.textContent = `${updated.stock} in stock`
      stock.input.value = ''
      tell(stockStatus, 'Stock adjusted.')
    })
    grid.append(panel(product.name, node('div', 'inventory-meta', node('span', 'sku', product.sku), stockLabel),
      node('div', 'stack', priceForm, stockForm)))
  }
  const label = field('Product name', 'name', { required: true, maxLength: 80 })
  const sku = field('SKU', 'sku', { required: true, maxLength: 32 })
  const price = field('Price (USD)', 'price', { type: 'number', min: '0', max: '21474836.47', step: '0.01', required: true })
  const stock = field('Initial stock', 'stock', { type: 'number', min: '0', max: '2147483647', step: '1', required: true })
  const submit = node('button', 'primary', 'Add product')
  const form = node('form', 'form-stack', label.label, sku.label, price.label, stock.label, submit, status)
  formAction(form, submit, status, async (fields) => {
    await request('/products', 'POST', {
      name: fields.get('name'), sku: fields.get('sku'),
      priceCents: Math.round(Number(fields.get('price')) * 100), stock: Number(fields.get('stock'))
    })
    await inventoryPage(content)
  })
  content.replaceChildren(node('div', 'catalog-layout', grid, panel('New product', form)))
}

async function teamPage(content) {
  const name = field('Display name', 'displayName', { required: true, maxLength: 80 })
  const email = field('Email address', 'email', { type: 'email', required: true, maxLength: 254 })
  const password = field('Initial password', 'password', { type: 'password', required: true, minLength: 12, maxLength: 128, autocomplete: 'new-password' })
  const create = node('button', 'primary', 'Add employee')
  const formStatus = notice()
  const listStatus = notice()
  const form = node('form', 'form-stack', name.label, email.label, password.label, create, formStatus)
  const list = node('div')
  async function loadTeam() {
    const team = await request('/employees')
    list.replaceChildren()
    for (const employee of team) {
      const toggle = button(employee.active ? 'Deactivate' : 'Reactivate', async (event) => {
        const control = event.currentTarget
        control.disabled = true
        tell(listStatus, '')
        try {
          await request(`/employees/${employee.id}`, 'PATCH', { active: !employee.active })
          await loadTeam()
          tell(listStatus, `${employee.displayName} ${employee.active ? 'deactivated' : 'reactivated'}.`)
        } catch (error) {
          tell(listStatus, error.message, true)
        } finally {
          control.disabled = false
        }
      })
      list.append(node('div', 'team-row',
        node('div', 'cell-stack', node('strong', '', employee.displayName), node('span', 'muted', employee.email)),
        node('div', 'actions', badge(employee.active ? 'Active' : 'Inactive', employee.active ? 'teal' : ''), toggle)
      ))
    }
    if (!team.length) list.append(empty('No employees yet.'))
  }
  formAction(form, create, formStatus, async (fields) => {
    await request('/employees', 'POST', Object.fromEntries(fields))
    form.reset()
    await loadTeam()
    tell(formStatus, 'Employee account created.')
  })
  content.replaceChildren(node('div', 'catalog-layout', panel('Employee accounts', listStatus, list), panel('New employee', form)))
  await loadTeam()
}

async function settingsPage(content) {
  const name = field('Display name', 'displayName', { required: true, maxLength: 80, value: account.displayName })
  const email = field('Email address', 'email', { value: account.email, readOnly: true })
  const save = node('button', 'primary', 'Save profile')
  const status = notice()
  const profile = node('form', 'form-stack', name.label, email.label, save, status)
  formAction(profile, save, status, async (fields) => {
    account = await request('/profile', 'PATCH', { displayName: fields.get('displayName') })
    name.input.value = account.displayName
    document.querySelector('#profile-name').textContent = account.displayName
    document.querySelector('#profile-avatar').textContent = account.displayName.slice(0, 1).toUpperCase()
    tell(status, 'Profile saved.')
  })
  const current = field('Current password', 'currentPassword', {
    type: 'password', required: true, maxLength: 128, autocomplete: 'current-password'
  })
  const replacement = field('New password', 'newPassword', {
    type: 'password', required: true, minLength: 12, maxLength: 128, autocomplete: 'new-password'
  })
  const savePassword = node('button', 'primary', 'Update password')
  const passwordStatus = notice()
  const passwordForm = node('form', 'form-stack', current.label, replacement.label, savePassword, passwordStatus)
  formAction(passwordForm, savePassword, passwordStatus, async (fields) => {
    await request('/profile/password', 'PATCH', Object.fromEntries(fields))
    passwordForm.reset()
    tell(passwordStatus, 'Password updated. Other sessions were signed out.')
  })
  const sections = node('div', 'settings-grid', panel('Your profile', profile), panel('Password', passwordForm))
  if (account.role === 'owner') {
    const storeName = field('Store name', 'name', { required: true, maxLength: 80, value: store.name })
    const footer = field('Receipt footer', 'receiptFooter', { maxLength: 240, value: store.receiptFooter })
    const saveStore = node('button', 'primary', 'Save store settings')
    const storeStatus = notice()
    const storeForm = node('form', 'form-stack', storeName.label, footer.label, saveStore, storeStatus)
    formAction(storeForm, saveStore, storeStatus, async (fields) => {
      store = await request('/store', 'PATCH', Object.fromEntries(fields))
      document.querySelector('#store-brand').textContent = store.name
      tell(storeStatus, 'Store settings saved.')
    })
    sections.append(panel('Store settings', storeForm))
  }
  content.replaceChildren(sections)
}

const pages = {
  shop: catalogPage,
  history: ordersPage,
  queue: (content) => ordersPage(content, true),
  counter: (content) => catalogPage(content, true),
  report: reportPage,
  inventory: inventoryPage,
  team: teamPage,
  settings: settingsPage
}

try {
  demoEnabled = (await request('/demo')).enabled
  account = await request('/session')
  store = await request('/store')
  await renderWorkspace(navigation[account.role][0][0])
} catch (error) {
  sessionEnded()
  loginScreen(false, error.status === 401 ? '' : 'Could not connect to the store. Try signing in again.')
}
