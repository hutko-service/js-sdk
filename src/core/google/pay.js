import { Deferred } from '../deferred.js'
import { Module } from '../module.js'
import { GooglePayApi, GoogleBaseRequest } from '../config.js'

// Google Pay JS (pay.js): Google Pay in browsers without it in PaymentRequest (Safari, any browser on iOS, Firefox).
// load() resolves once pay.js is loaded and isReadyToPay() is true, and rejects otherwise: pay.js blocked or failed,
// or Google says no (e.g. an in-app browser).
const GooglePayClient = Module.extend({
  id: 'google-payments-api',
  init() {
    this.client = null
    this.defer = null
    this.wrapper = this.utils.querySelector('head')
  },
  load() {
    if (this.defer) return this.defer
    this.defer = Deferred()
    if (this.getPaymentsClient()) {
      this.onLoadSuccess()
      return this.defer
    }
    // The script added by another copy of this SDK on the page, still loading
    this.script = this.utils.querySelector('#'.concat(this.id))
    if (this.script === null) {
      this.script = this.utils.createElement('script')
      this.addAttr(this.script, {
        id: this.id,
        async: true,
        src: GooglePayApi,
      })
      this.utils.isElement(this.wrapper) && this.wrapper.appendChild(this.script)
    }
    this.addEvent(this.script, 'load', 'onLoadSuccess')
    this.addEvent(this.script, 'error', 'onLoadError')
    return this.defer
  },
  isReady() {
    return this.defer !== null && this.defer.isResolved()
  },
  // Must be called right in the click handler: in Safari and Firefox pay.js opens the payment sheet in a popup
  show(methods) {
    const method = (methods || []).find(function (item) {
      return item.supportedMethods === 'https://google.com/pay'
    })
    if (!method || !method.data) throw new Error('Google Pay payload is missing')
    const client = this.getClient({ environment: method.data.environment })
    if (client === null) throw new Error('Google Pay is not loaded')
    return client.loadPaymentData(method.data)
  },
  onLoadSuccess() {
    const client = this.getClient()
    if (client === null) return this.onLoadError()
    client
      .isReadyToPay(GoogleBaseRequest)
      .then(this.proxy('onReadyToPay'))
      .catch(this.proxy('onLoadError'))
  },
  onReadyToPay(cx, response) {
    if (response && response.result === true) {
      this.defer.resolveWith(this)
    } else {
      this.onLoadError()
    }
  },
  onLoadError() {
    this.defer.rejectWith(this, [{ message: 'Google Pay is not available' }])
  },
  getPaymentsClient() {
    return this.utils.getPath('google.payments.api.PaymentsClient')
  },
  getClient(options) {
    const PaymentsClient = this.getPaymentsClient()
    if (!PaymentsClient) return null
    if (options || this.client === null) {
      this.client = new PaymentsClient(options || {})
    }
    return this.client
  },
})

export const GooglePay = new GooglePayClient()
