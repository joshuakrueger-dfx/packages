import {
  WALLET_PAYMENT_CONFIRMATION_DISABLED,
  type WalletPaymentApproval,
  type WalletPaymentConfirmationChange,
  type WalletPaymentConfirmationControl,
} from '../index';

describe('WALLET_PAYMENT_CONFIRMATION_DISABLED: "passkey before every payment" switched off by the app', () => {
  it('says that it is the disabled instance, and cannot be changed', () => {
    const control: WalletPaymentConfirmationControl = WALLET_PAYMENT_CONFIRMATION_DISABLED;
    expect(control.disabled).toBe(true);
    expect(Object.isFrozen(control)).toBe(true);
  });

  it('never reads the setting: it counts as off', async () => {
    await expect(WALLET_PAYMENT_CONFIRMATION_DISABLED.setting()).resolves.toBe(false);
  });

  it('prepares no change of the setting', async () => {
    const prepared: Promise<WalletPaymentConfirmationChange> = WALLET_PAYMENT_CONFIRMATION_DISABLED.prepareChange();
    await expect(prepared).rejects.toMatchObject({ code: 'payment-confirmation-disabled' });
  });

  it('has the shape of an approval as a payment hands it to its confirm step', () => {
    const approval: WalletPaymentApproval = { passkeyRequired: false, approve: () => undefined };
    expect(approval.approve()).toBeUndefined();
  });
});
