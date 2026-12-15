const { detectPayment } = require('./src/services/subscriptionDetector');

const tests = [
  {
    name: '1. Successful standard purchase (Nike shoes order)',
    email: {
      from: 'orders@nike.com',
      subject: 'Order Confirmation: Your Nike Order #12345',
      body: 'Thank you for your order! Your items ordered: Nike Air Zoom. Shipping address: 123 Main St. Total amount: ₹2,499.00. Paid successfully via UPI. Payment ID: pay_nike_123',
      amount: 2499,
      currency: 'INR',
      gmailMessageId: 'msg_nike_1',
    },
    expectCategory: 'PAYMENT',
    expectType: 'payment',
  },
  {
    name: '2. Successful recurring subscription (Netflix)',
    email: {
      from: 'info@netflix.com',
      subject: 'Your Netflix monthly membership charge',
      body: 'Thank you for your payment. Your monthly membership renewed on Oct 24, 2026. Paid successfully: ₹649.00. Next billing date: Nov 24, 2026. Payment ID: nflx_oct_2026',
      amount: 649,
      currency: 'INR',
      gmailMessageId: 'msg_nflx_1',
    },
    expectCategory: 'SUBSCRIPTION',
    expectType: 'subscription',
  },
  {
    name: '3. Failed payment',
    email: {
      from: 'billing@spotify.com',
      subject: 'Payment failed for your Spotify subscription',
      body: 'We could not process your payment of ₹179.00. Your card was declined. Please update your payment method to keep your subscription active.',
      amount: 179,
      currency: 'INR',
      gmailMessageId: 'msg_spot_fail',
    },
    expectStatus: 'failed',
    expectCategory: 'FAILED',
  },
  {
    name: '4. Pending payment',
    email: {
      from: 'payments@merchant.com',
      subject: 'Payment pending authorization',
      body: 'Your payment of ₹1,200.00 is processing and pending authorization. We will notify you once completed.',
      amount: 1200,
      currency: 'INR',
      gmailMessageId: 'msg_pending_1',
    },
    expectStatus: 'pending',
    expectCategory: 'PENDING',
  },
  {
    name: '5. Trial-ending reminder without payment',
    email: {
      from: 'support@adobe.com',
      subject: 'Your 14-day free trial is ending in 3 days',
      body: 'Reminder: Your trial for Adobe Creative Cloud will expire on Nov 1. Your card will be charged ₹4,230 on Nov 1 unless cancelled.',
      amount: 4230,
      currency: 'INR',
      gmailMessageId: 'msg_adobe_trial',
    },
    expectStatus: 'unpaid',
    expectCategory: 'UNPAID',
  },
  {
    name: '6. Standard purchase from subscription-based merchant (Amazon order)',
    email: {
      from: 'auto-confirm@amazon.in',
      subject: 'Amazon.in Order Confirmation for order #402-1234567-8901234',
      body: 'Thank you for your order! Items ordered: Logitech Wireless Mouse. Shipped to: Preet. Total: ₹995.00. Paid successfully via Amazon Pay. Order #402-1234567-8901234.',
      amount: 995,
      currency: 'INR',
      gmailMessageId: 'msg_amz_order_1',
    },
    expectCategory: 'PAYMENT',
    expectType: 'payment',
    expectService: 'Amazon',
  },
  {
    name: '7. Ambiguous transaction (no recurring terms, no cart/shipping)',
    email: {
      from: 'billing@acmesolutions.com',
      subject: 'Payment Receipt from Acme Solutions',
      body: 'You made a payment to Acme Solutions. Paid successfully: ₹850.00. Payment ID: pay_acme_789. Thank you for your payment.',
      amount: 850,
      currency: 'INR',
      gmailMessageId: 'msg_acme_1',
    },
    expectCategory: 'NEEDS_REVIEW',
    expectType: 'needs_review',
  },
];

let allPassed = true;
for (const t of tests) {
  const result = detectPayment(t.email);
  if (t.expectStatus) {
    if (!result || result.payment_status !== t.expectStatus || result.category !== t.expectCategory) {
      console.error('FAIL: ' + t.name + ' expected ' + t.expectCategory + '/' + t.expectStatus + ' but got: ' + JSON.stringify(result));
      allPassed = false;
    } else {
      console.log('PASS: ' + t.name + ' -> rejected from completed spend cleanly (' + result.category + '/' + result.payment_status + ').');
    }
  } else {
    if (!result) {
      console.error('FAIL: ' + t.name + ' expected result but got null.');
      allPassed = false;
    } else if (result.category !== t.expectCategory || result.payment_type !== t.expectType) {
      console.error('FAIL: ' + t.name + ' expected ' + t.expectCategory + '/' + t.expectType + ' but got: ' + result.category + '/' + result.payment_type);
      allPassed = false;
    } else if (t.expectService && result.service_name !== t.expectService) {
      console.error('FAIL: ' + t.name + ' expected service ' + t.expectService + ' but got: ' + result.service_name);
      allPassed = false;
    } else {
      console.log('PASS: ' + t.name + ' -> category: ' + result.category + ', type: ' + result.payment_type + ', service: ' + result.service_name);
    }
  }
}

if (!allPassed) {
  process.exit(1);
} else {
  console.log('\nAll 7 classification unit tests PASSED successfully!');
}
