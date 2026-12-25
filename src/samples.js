'use strict';
/** Demo ledgers. Amounts are integer minor-unit strings (cents). */

const SAMPLES = {
  clean: {
    label: 'Clean ledger (reconciles)',
    ledger: {
      currency: 'USD',
      expected: [
        { id: 'pay-001', type: 'payout', amountMinor: '125000', ref: 'creator-a-june' },
        { id: 'fee-001', type: 'fee', amountMinor: '3750', ref: 'creator-a-june' },
        { id: 'pay-002', type: 'payout', amountMinor: '80000', ref: 'creator-b-june' },
        { id: 'fee-002', type: 'fee', amountMinor: '2400', ref: 'creator-b-june' },
      ],
      actual: [
        { id: 'pay-001', type: 'payout', amountMinor: '125000', ref: 'creator-a-june' },
        { id: 'fee-001', type: 'fee', amountMinor: '3750', ref: 'creator-a-june' },
        { id: 'pay-002', type: 'payout', amountMinor: '80000', ref: 'creator-b-june' },
        { id: 'fee-002', type: 'fee', amountMinor: '2400', ref: 'creator-b-june' },
      ],
    },
  },
  messy: {
    label: 'Duplicate + missing + fee drift + double refund',
    ledger: {
      currency: 'USD',
      expected: [
        { id: 'pay-101', type: 'payout', amountMinor: '250000', ref: 'seller-x' },
        { id: 'fee-101', type: 'fee', amountMinor: '7500', ref: 'seller-x' },
        { id: 'pay-102', type: 'payout', amountMinor: '99000', ref: 'seller-y' },
        { id: 'ref-101', type: 'refund', amountMinor: '15000', ref: 'order-77' },
      ],
      actual: [
        { id: 'pay-101', type: 'payout', amountMinor: '250000', ref: 'seller-x' },
        { id: 'pay-101', type: 'payout', amountMinor: '250000', ref: 'seller-x' },
        { id: 'fee-101', type: 'fee', amountMinor: '7900', ref: 'seller-x' },
        { id: 'ref-101', type: 'refund', amountMinor: '15000', ref: 'order-77' },
        { id: 'ref-102', type: 'refund', amountMinor: '15000', ref: 'order-77' },
      ],
    },
  },
  big: {
    label: 'Huge amounts (> 2^53, BigInt proof)',
    ledger: {
      currency: 'USD',
      expected: [
        { id: 'pay-big', type: 'payout', amountMinor: '900719925474099300', ref: 'whale' },
        { id: 'fee-big', type: 'fee', amountMinor: '123456789012345678', ref: 'whale' },
      ],
      actual: [
        { id: 'pay-big', type: 'payout', amountMinor: '900719925474099301', ref: 'whale' },
        { id: 'fee-big', type: 'fee', amountMinor: '123456789012345678', ref: 'whale' },
      ],
    },
  },
};

module.exports = { SAMPLES };
