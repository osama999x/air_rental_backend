const COPY: Record<string, Record<string, { title: string; body: string }>> = {
  en: {
    'chat.message': { title: 'New message', body: 'You have a new tenancy message.' },
    'rent.reminder': { title: 'Rent reminder', body: 'A rent payment is coming due.' },
    'rent.proof_submitted': { title: 'Rent proof submitted', body: 'A rent payment proof is waiting for review.' },
    'rent.payment_approved': { title: 'Rent payment approved', body: 'Your rent payment was approved.' },
    'rent.payment_rejected': { title: 'Rent payment rejected', body: 'Your rent payment was rejected.' },
  },
  ur: {
    'chat.message': { title: 'نیا پیغام', body: 'آپ کے لیے کرایہ داری کا نیا پیغام ہے۔' },
    'rent.reminder': { title: 'کرایہ یاددہانی', body: 'کرایہ کی ادائیگی قریب ہے۔' },
    'rent.proof_submitted': { title: 'کرایہ ثبوت جمع', body: 'کرایہ ادائیگی کا ثبوت جائزے کا منتظر ہے۔' },
    'rent.payment_approved': { title: 'کرایہ منظور', body: 'آپ کی کرایہ ادائیگی منظور ہو گئی۔' },
    'rent.payment_rejected': { title: 'کرایہ مسترد', body: 'آپ کی کرایہ ادائیگی مسترد ہو گئی۔' },
  },
  hi: {
    'chat.message': { title: 'नया संदेश', body: 'आपके लिए किरायेदारी का नया संदेश है।' },
    'rent.reminder': { title: 'किराया अनुस्मारक', body: 'किराए का भुगतान जल्द देय है।' },
    'rent.proof_submitted': { title: 'किराया प्रमाण जमा', body: 'किराया भुगतान प्रमाण समीक्षा की प्रतीक्षा में है।' },
    'rent.payment_approved': { title: 'किराया स्वीकृत', body: 'आपका किराया भुगतान स्वीकृत हो गया।' },
    'rent.payment_rejected': { title: 'किराया अस्वीकृत', body: 'आपका किराया भुगतान अस्वीकृत हो गया।' },
  },
  zh: {
    'chat.message': { title: '新消息', body: '您有一条新的租约消息。' },
    'rent.reminder': { title: '租金提醒', body: '有一笔租金即将到期。' },
    'rent.proof_submitted': { title: '租金凭证已提交', body: '有一份租金付款凭证等待审核。' },
    'rent.payment_approved': { title: '租金付款已批准', body: '您的租金付款已获批准。' },
    'rent.payment_rejected': { title: '租金付款已拒绝', body: '您的租金付款已被拒绝。' },
  },
  es: {
    'chat.message': { title: 'Nuevo mensaje', body: 'Tienes un mensaje nuevo del alquiler.' },
    'rent.reminder': { title: 'Recordatorio de alquiler', body: 'Hay un pago de alquiler próximo.' },
    'rent.proof_submitted': { title: 'Comprobante enviado', body: 'Un comprobante de alquiler espera revisión.' },
    'rent.payment_approved': { title: 'Pago aprobado', body: 'Tu pago de alquiler fue aprobado.' },
    'rent.payment_rejected': { title: 'Pago rechazado', body: 'Tu pago de alquiler fue rechazado.' },
  },
  ar: {
    'chat.message': { title: 'رسالة جديدة', body: 'لديك رسالة إيجار جديدة.' },
    'rent.reminder': { title: 'تذكير بالإيجار', body: 'دفعة إيجار مستحقة قريباً.' },
    'rent.proof_submitted': { title: 'تم إرسال إثبات الإيجار', body: 'إثبات دفع الإيجار بانتظار المراجعة.' },
    'rent.payment_approved': { title: 'تمت الموافقة على الدفع', body: 'تمت الموافقة على دفعة الإيجار.' },
    'rent.payment_rejected': { title: 'تم رفض الدفع', body: 'تم رفض دفعة الإيجار.' },
  },
  fr: {
    'chat.message': { title: 'Nouveau message', body: 'Vous avez un nouveau message de location.' },
    'rent.reminder': { title: 'Rappel de loyer', body: 'Un paiement de loyer arrive à échéance.' },
    'rent.proof_submitted': { title: 'Justificatif envoyé', body: 'Un justificatif de loyer attend une vérification.' },
    'rent.payment_approved': { title: 'Paiement approuvé', body: 'Votre paiement de loyer a été approuvé.' },
    'rent.payment_rejected': { title: 'Paiement refusé', body: 'Votre paiement de loyer a été refusé.' },
  },
  pt: {
    'chat.message': { title: 'Nova mensagem', body: 'Você tem uma nova mensagem do aluguel.' },
    'rent.reminder': { title: 'Lembrete de aluguel', body: 'Um pagamento de aluguel está próximo.' },
    'rent.proof_submitted': { title: 'Comprovante enviado', body: 'Um comprovante de aluguel aguarda revisão.' },
    'rent.payment_approved': { title: 'Pagamento aprovado', body: 'Seu pagamento de aluguel foi aprovado.' },
    'rent.payment_rejected': { title: 'Pagamento recusado', body: 'Seu pagamento de aluguel foi recusado.' },
  },
  ru: {
    'chat.message': { title: 'Новое сообщение', body: 'У вас новое сообщение по аренде.' },
    'rent.reminder': { title: 'Напоминание об аренде', body: 'Скоро срок оплаты аренды.' },
    'rent.proof_submitted': { title: 'Чек отправлен', body: 'Чек оплаты аренды ожидает проверки.' },
    'rent.payment_approved': { title: 'Платёж одобрен', body: 'Ваш платёж аренды одобрен.' },
    'rent.payment_rejected': { title: 'Платёж отклонён', body: 'Ваш платёж аренды отклонён.' },
  },
  bn: {
    'chat.message': { title: 'নতুন বার্তা', body: 'আপনার জন্য ভাড়ার নতুন বার্তা আছে।' },
    'rent.reminder': { title: 'ভাড়া অনুস্মারক', body: 'ভাড়ার পেমেন্ট শিগগিরই বাকি।' },
    'rent.proof_submitted': { title: 'ভাড়ার প্রমাণ জমা', body: 'ভাড়া পেমেন্টের প্রমাণ পর্যালোচনার অপেক্ষায়।' },
    'rent.payment_approved': { title: 'ভাড়া অনুমোদিত', body: 'আপনার ভাড়া পেমেন্ট অনুমোদিত হয়েছে।' },
    'rent.payment_rejected': { title: 'ভাড়া প্রত্যাখ্যাত', body: 'আপনার ভাড়া পেমেন্ট প্রত্যাখ্যাত হয়েছে।' },
  },
  'ur-Latn': {
    'chat.message': { title: 'Naya paigham', body: 'Aap ke liye kiraya dari ka naya paigham hai.' },
    'rent.reminder': { title: 'Kiraya yaad dahani', body: 'Kiraye ki adaiigi qareeb hai.' },
    'rent.proof_submitted': { title: 'Kiraya saboot jama', body: 'Kiraya adaiigi ka saboot jaizay ka muntazir hai.' },
    'rent.payment_approved': { title: 'Kiraya manzoor', body: 'Aap ki kiraya adaiigi manzoor ho gayi.' },
    'rent.payment_rejected': { title: 'Kiraya mustarad', body: 'Aap ki kiraya adaiigi mustarad ho gayi.' },
  },
};

export function pushCopy(language: string | null | undefined, type: string, title: string, body: string) {
  const code = String(language || 'en');
  const table = COPY[code] || COPY[code.split('-')[0]] || COPY.en;
  return table[type] || { title, body };
}
