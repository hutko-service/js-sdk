/**
 * @jest-environment jsdom
 */
import { jest, describe, test, expect, beforeEach } from '@jest/globals'

const GOOGLE_PAY_JS = 'https://pay.google.com/gp/p/js/pay.js'

const wait = (ms = 60) => new Promise((resolve) => setTimeout(resolve, ms))

const pending = () => new Promise(() => {})

// Google Pay JS (pay.js): window.google.payments.api.PaymentsClient
const installPayJs = (options = {}) => {
  const { ready = true, readyError = null, loadPaymentData = pending } = options
  const instances = []
  function PaymentsClient(clientOptions) {
    this.options = clientOptions
    this.isReadyToPay = jest.fn(() =>
      readyError ? Promise.reject(readyError) : Promise.resolve({ result: ready })
    )
    this.loadPaymentData = jest.fn(loadPaymentData)
    instances.push(this)
  }
  PaymentsClient.instances = instances
  PaymentsClient.last = () => instances[instances.length - 1]
  PaymentsClient.countPayments = () =>
    instances.reduce((count, client) => count + client.loadPaymentData.mock.calls.length, 0)
  window.google = { payments: { api: { PaymentsClient } } }
  return PaymentsClient
}

// Chrome, Edge: Google Pay in PaymentRequest
const installPaymentRequest = (options = {}) => {
  const { canMakePayment = true } = options
  function PaymentRequest(methods, details, requestOptions) {
    this.methods = methods
    this.details = details
    this.options = requestOptions
    this.canMakePayment = jest.fn(() => Promise.resolve(canMakePayment))
    this.show = jest.fn(pending)
  }
  window.PaymentRequest = PaymentRequest
  return PaymentRequest
}

const googleData = {
  environment: 'TEST',
  apiVersion: 2,
  apiVersionMinor: 0,
  merchantInfo: { merchantName: 'Shop' },
  transactionInfo: { totalPriceStatus: 'FINAL', totalPrice: '100.50', currencyCode: 'UAH' },
}

// The payload format of api.checkout.pay -> methods (checkout layer, parseMethods)
const createPayload = (allowed = ['google']) => {
  const details = { id: '', total: { label: 'Shop', amount: { value: 100.5, currency: 'UAH' } } }
  const options = { requestPayerEmail: false }
  const provider = {}
  if (allowed.includes('google')) {
    provider.google = {
      methods: [{ supportedMethods: 'https://google.com/pay', data: googleData }],
      details,
      options,
    }
  }
  return { payment_system: 'mobile_pay', allowed, provider }
}

const getPayJsScripts = () => document.querySelectorAll(`script[src="${GOOGLE_PAY_JS}"]`)

let modules

// utils.js reads window.PaymentRequest when it is imported: set it up before this
const loadModules = async () => {
  jest.resetModules()
  const request = await import('../src/core/payment/request.js')
  return { PaymentRequestApi: request.PaymentRequestApi }
}

const createRequest = async (params = {}) => {
  const request = new modules.PaymentRequestApi(params)
  const events = { supported: [], error: [], details: [] }
  request.on('supported', (supported) => events.supported.push(supported.provider.slice()))
  request.on('error', (error) => events.error.push(error))
  request.on('details', (details) => events.details.push(details))
  await request.getSupportedMethods()
  return { request, events }
}

// Safari, iOS, Firefox: pay.js is loaded and ready
const prepareFallback = async (payJsOptions) => {
  const { request, events } = await createRequest()
  request.setPayload(createPayload())
  const PaymentsClient = installPayJs(payJsOptions)
  getPayJsScripts()[0].dispatchEvent(new Event('load'))
  await wait()
  return { request, events, PaymentsClient }
}

beforeEach(async () => {
  delete window.google
  delete window.PaymentRequest
  delete window.ApplePaySession
  document.head.innerHTML = ''
  document.body.innerHTML = ''
  modules = await loadModules()
})

describe('Google Pay availability', () => {
  test('Google Pay in PaymentRequest (Chrome, Edge): supported at once, pay.js is not loaded', async () => {
    installPaymentRequest()
    modules = await loadModules()
    const { request, events } = await createRequest()
    expect(events.supported).toEqual([['google']])
    expect(request.supported.fallback).toBe(false)

    request.setPayload(createPayload())
    await wait()
    expect(getPayJsScripts()).toHaveLength(0)
    expect(events.supported).toHaveLength(1)
  })

  test('no Google Pay in PaymentRequest (Safari, iOS, Firefox): supported only once pay.js is ready', async () => {
    installPaymentRequest({ canMakePayment: false })
    modules = await loadModules()
    const { request, events } = await createRequest()
    expect(events.supported).toEqual([[]])
    expect(request.supported.fallback).toBe(true)
    expect(getPayJsScripts()).toHaveLength(0)

    request.setPayload(createPayload())
    const scripts = getPayJsScripts()
    expect(scripts).toHaveLength(1)
    await wait()
    // pay.js is still loading: the button is not shown yet
    expect(events.supported).toEqual([[]])

    const PaymentsClient = installPayJs()
    scripts[0].dispatchEvent(new Event('load'))
    await wait()
    expect(PaymentsClient.instances[0].isReadyToPay).toHaveBeenCalledTimes(1)
    expect(events.supported).toEqual([[], ['google']])
    expect(events.error).toEqual([])

    // payload updates don't load pay.js again and don't repeat the event
    request.setPayload(createPayload())
    await wait()
    expect(getPayJsScripts()).toHaveLength(1)
    expect(events.supported).toHaveLength(2)
  })

  test('pay.js is not loaded when the gateway does not allow Google Pay', async () => {
    const { request } = await createRequest()
    request.setPayload(createPayload(['apple']))
    await wait()
    expect(getPayJsScripts()).toHaveLength(0)
  })

  test('pay.js is not loaded when the merchant renders no Google Pay button', async () => {
    const { request } = await createRequest({ methods: ['apple'] })
    request.setPayload(createPayload())
    await wait()
    expect(getPayJsScripts()).toHaveLength(0)
  })

  test('isReadyToPay() is false (e.g. an in-app browser): Google Pay stays unsupported without errors', async () => {
    const { events } = await prepareFallback({ ready: false })
    expect(events.supported).toEqual([[]])
    expect(events.error).toEqual([])
  })

  test('isReadyToPay() fails: Google Pay stays unsupported', async () => {
    const { events } = await prepareFallback({ readyError: new Error('Internal error') })
    expect(events.supported).toEqual([[]])
    expect(events.error).toEqual([])
  })

  test('pay.js failed to load (CSP, content blocker): Google Pay stays unsupported', async () => {
    const { request, events } = await createRequest()
    request.setPayload(createPayload())
    getPayJsScripts()[0].dispatchEvent(new Event('error'))
    await wait()
    expect(events.supported).toEqual([[]])
    expect(events.error).toEqual([])
  })

  test('the page already has pay.js: no script, isReadyToPay() is still checked', async () => {
    const PaymentsClient = installPayJs()
    const { request, events } = await createRequest()
    request.setPayload(createPayload())
    await wait()
    expect(getPayJsScripts()).toHaveLength(0)
    expect(PaymentsClient.instances[0].isReadyToPay).toHaveBeenCalledTimes(1)
    expect(events.supported).toEqual([[], ['google']])
  })

  test('the page already has the pay.js script that is still loading: no second script', async () => {
    const script = document.createElement('script')
    script.id = 'google-payments-api'
    script.src = GOOGLE_PAY_JS
    document.head.appendChild(script)
    const { request, events } = await createRequest()
    request.setPayload(createPayload())
    expect(getPayJsScripts()).toHaveLength(1)

    installPayJs()
    script.dispatchEvent(new Event('load'))
    await wait()
    expect(events.supported).toEqual([[], ['google']])
  })
})

describe('Google Pay payment via pay.js', () => {
  test('success: loadPaymentData() is called right in pay(), details event', async () => {
    const paymentData = {
      apiVersion: 2,
      paymentMethodData: { type: 'CARD', tokenizationData: { token: 'token' } },
    }
    const { request, events, PaymentsClient } = await prepareFallback({
      loadPaymentData: () => Promise.resolve(paymentData),
    })
    request.pay('google')
    // synchronously, within the click: otherwise Safari blocks the pay.js popup
    const client = PaymentsClient.last()
    expect(client.options).toEqual({ environment: 'TEST' })
    expect(client.loadPaymentData).toHaveBeenCalledWith(googleData)
    expect(request.isPending()).toBe(true)

    await wait(0)
    expect(events.details).toEqual([{ payment_system: 'mobile_pay', data: paymentData }])
    expect(events.error).toEqual([])
    expect(request.isPending()).toBe(false)
  })

  test('closed by the customer: error with code 20', async () => {
    const { request, events } = await prepareFallback({
      loadPaymentData: () =>
        Promise.reject({ statusCode: 'CANCELED', statusMessage: 'User closed' }),
    })
    request.pay('google')
    await wait(0)
    expect(events.error).toEqual([{ code: 20, message: 'Payment request was cancelled' }])
    expect(events.details).toEqual([])
  })

  test('a pay.js error: its statusCode and statusMessage, the button is not blocked', async () => {
    const { request, events, PaymentsClient } = await prepareFallback({
      loadPaymentData: () =>
        Promise.reject({ statusCode: 'DEVELOPER_ERROR', statusMessage: 'Invalid merchantId' }),
    })
    request.pay('google')
    await wait(0)
    expect(events.error).toEqual([{ code: 'DEVELOPER_ERROR', message: 'Invalid merchantId' }])
    expect(request.isPending()).toBe(false)

    request.pay('google')
    expect(PaymentsClient.countPayments()).toBe(2)
  })

  test('pay.js is not ready yet: an error at once instead of waiting, the button is not blocked', async () => {
    const { request, events } = await createRequest()
    request.setPayload(createPayload())
    // the button is shown only once pay.js is ready, but a consumer may set the methods itself
    request.setSupported({ fallback: true, provider: ['google'] })
    request.pay('google')
    expect(events.error).toEqual([{ message: 'Google Pay is not ready' }])
    expect(request.isPending()).toBe(false)

    // pay.js loaded later doesn't open the payment sheet without a click
    const PaymentsClient = installPayJs()
    getPayJsScripts()[0].dispatchEvent(new Event('load'))
    await wait()
    expect(PaymentsClient.countPayments()).toBe(0)
  })

  test('the gateway payload has no Google Pay method: an error, the button is not blocked', async () => {
    const { request, events } = await prepareFallback()
    request.payload = {
      payment_system: 'mobile_pay',
      allowed: ['google'],
      provider: { google: { methods: [] } },
    }
    request.pay('google')
    expect(events.error).toEqual([{ code: undefined, message: 'Google Pay payload is missing' }])
    expect(request.isPending()).toBe(false)
  })
})
