type PhoneMessageKey =
  | 'noPhone'
  | 'invalidPhone'
  | 'alreadyVerified'
  | 'tooSoon'
  | 'smsNotConfigured'
  | 'smsFailed'
  | 'invalidCode'
  | 'tooManyAttempts'
  | 'codeSent'
  | 'smsBody';

const MESSAGES: Record<string, Record<PhoneMessageKey, string>> = {
  en: {
    noPhone: 'Add a phone number to your profile before requesting a verification code.',
    invalidPhone: 'Enter a valid phone number.',
    alreadyVerified: 'This phone number is already verified.',
    tooSoon: 'Please wait 30 seconds before requesting another code.',
    smsNotConfigured: 'SMS is not configured yet. Try again later.',
    smsFailed: 'The verification SMS could not be sent. Try again in a minute.',
    invalidCode: 'Verification code is invalid or expired.',
    tooManyAttempts: 'Too many attempts. Request a new code.',
    codeSent: 'Verification code sent',
    smsBody: 'Your Rentencil verification code is {code}. It expires in 10 minutes.',
  },
  ur: {
    noPhone: 'تصدیقی کوڈ مانگنے سے پہلے اپنے پروفائل میں فون نمبر شامل کریں۔',
    invalidPhone: 'درست فون نمبر درج کریں۔',
    alreadyVerified: 'یہ فون نمبر پہلے سے تصدیق شدہ ہے۔',
    tooSoon: 'نیا کوڈ مانگنے سے پہلے 30 سیکنڈ انتظار کریں۔',
    smsNotConfigured: 'ایس ایم ایس ابھی ترتیب نہیں دیا گیا۔ بعد میں دوبارہ کوشش کریں۔',
    smsFailed: 'تصدیقی ایس ایم ایس نہیں بھیجا جا سکا۔ ایک منٹ بعد دوبارہ کوشش کریں۔',
    invalidCode: 'تصدیقی کوڈ غلط یا میعاد ختم ہے۔',
    tooManyAttempts: 'بہت زیادہ کوششیں۔ نیا کوڈ مانگیں۔',
    codeSent: 'تصدیقی کوڈ بھیج دیا گیا',
    smsBody: 'آپ کا Rentencil تصدیقی کوڈ {code} ہے۔ یہ 10 منٹ میں ختم ہو جائے گا۔',
  },
  hi: {
    noPhone: 'सत्यापन कोड मांगने से पहले अपनी प्रोफ़ाइल में फ़ोन नंबर जोड़ें।',
    invalidPhone: 'मान्य फ़ोन नंबर दर्ज करें।',
    alreadyVerified: 'यह फ़ोन नंबर पहले से सत्यापित है।',
    tooSoon: 'दूसरा कोड मांगने से पहले 30 सेकंड प्रतीक्षा करें।',
    smsNotConfigured: 'एसएमएस अभी कॉन्फ़िगर नहीं है। बाद में फिर कोशिश करें।',
    smsFailed: 'सत्यापन एसएमएस नहीं भेजा जा सका। एक मिनट बाद फिर कोशिश करें।',
    invalidCode: 'सत्यापन कोड गलत है या समाप्त हो गया है।',
    tooManyAttempts: 'बहुत अधिक प्रयास। नया कोड मांगें।',
    codeSent: 'सत्यापन कोड भेज दिया गया',
    smsBody: 'आपका Rentencil सत्यापन कोड {code} है। यह 10 मिनट में समाप्त हो जाएगा।',
  },
  zh: {
    noPhone: '请先在个人资料中添加手机号，再请求验证码。',
    invalidPhone: '请输入有效的手机号。',
    alreadyVerified: '该手机号已验证。',
    tooSoon: '请等待 30 秒后再请求新的验证码。',
    smsNotConfigured: '短信尚未配置，请稍后再试。',
    smsFailed: '验证短信发送失败，请一分钟后再试。',
    invalidCode: '验证码无效或已过期。',
    tooManyAttempts: '尝试次数过多，请重新获取验证码。',
    codeSent: '验证码已发送',
    smsBody: '您的 Rentencil 验证码是 {code}，10 分钟内有效。',
  },
  es: {
    noPhone: 'Añade un número de teléfono a tu perfil antes de pedir un código.',
    invalidPhone: 'Introduce un número de teléfono válido.',
    alreadyVerified: 'Este número de teléfono ya está verificado.',
    tooSoon: 'Espera 30 segundos antes de pedir otro código.',
    smsNotConfigured: 'El SMS aún no está configurado. Inténtalo más tarde.',
    smsFailed: 'No se pudo enviar el SMS de verificación. Inténtalo en un minuto.',
    invalidCode: 'El código de verificación no es válido o ha caducado.',
    tooManyAttempts: 'Demasiados intentos. Pide un código nuevo.',
    codeSent: 'Código de verificación enviado',
    smsBody: 'Tu código de verificación de Rentencil es {code}. Caduca en 10 minutos.',
  },
  ar: {
    noPhone: 'أضف رقم هاتف إلى ملفك قبل طلب رمز التحقق.',
    invalidPhone: 'أدخل رقم هاتف صالحاً.',
    alreadyVerified: 'رقم الهاتف هذا موثّق مسبقاً.',
    tooSoon: 'انتظر 30 ثانية قبل طلب رمز آخر.',
    smsNotConfigured: 'الرسائل النصية غير مهيأة بعد. حاول لاحقاً.',
    smsFailed: 'تعذر إرسال رسالة التحقق. حاول مرة أخرى بعد دقيقة.',
    invalidCode: 'رمز التحقق غير صالح أو منتهٍ.',
    tooManyAttempts: 'محاولات كثيرة جداً. اطلب رمزاً جديداً.',
    codeSent: 'تم إرسال رمز التحقق',
    smsBody: 'رمز التحقق في Rentencil هو {code}. ينتهي خلال 10 دقائق.',
  },
  fr: {
    noPhone: 'Ajoutez un numéro de téléphone à votre profil avant de demander un code.',
    invalidPhone: 'Saisissez un numéro de téléphone valide.',
    alreadyVerified: 'Ce numéro de téléphone est déjà vérifié.',
    tooSoon: 'Attendez 30 secondes avant de demander un autre code.',
    smsNotConfigured: "Les SMS ne sont pas encore configurés. Réessayez plus tard.",
    smsFailed: "Le SMS de vérification n'a pas pu être envoyé. Réessayez dans une minute.",
    invalidCode: 'Le code de vérification est invalide ou expiré.',
    tooManyAttempts: 'Trop de tentatives. Demandez un nouveau code.',
    codeSent: 'Code de vérification envoyé',
    smsBody: 'Votre code de vérification Rentencil est {code}. Il expire dans 10 minutes.',
  },
  pt: {
    noPhone: 'Adicione um número de telefone ao perfil antes de pedir um código.',
    invalidPhone: 'Introduza um número de telefone válido.',
    alreadyVerified: 'Este número de telefone já está verificado.',
    tooSoon: 'Aguarde 30 segundos antes de pedir outro código.',
    smsNotConfigured: 'O SMS ainda não está configurado. Tente mais tarde.',
    smsFailed: 'Não foi possível enviar o SMS de verificação. Tente novamente dentro de um minuto.',
    invalidCode: 'O código de verificação é inválido ou expirou.',
    tooManyAttempts: 'Demasiadas tentativas. Peça um código novo.',
    codeSent: 'Código de verificação enviado',
    smsBody: 'O seu código de verificação Rentencil é {code}. Expira em 10 minutos.',
  },
  ru: {
    noPhone: 'Добавьте номер телефона в профиль, прежде чем запрашивать код.',
    invalidPhone: 'Введите действительный номер телефона.',
    alreadyVerified: 'Этот номер телефона уже подтверждён.',
    tooSoon: 'Подождите 30 секунд, прежде чем запрашивать новый код.',
    smsNotConfigured: 'SMS ещё не настроены. Попробуйте позже.',
    smsFailed: 'Не удалось отправить SMS с кодом. Попробуйте через минуту.',
    invalidCode: 'Код подтверждения неверный или истёк.',
    tooManyAttempts: 'Слишком много попыток. Запросите новый код.',
    codeSent: 'Код подтверждения отправлен',
    smsBody: 'Ваш код подтверждения Rentencil: {code}. Он действует 10 минут.',
  },
  bn: {
    noPhone: 'যাচাইকরণ কোড চাওয়ার আগে প্রোফাইলে ফোন নম্বর যোগ করুন।',
    invalidPhone: 'সঠিক ফোন নম্বর লিখুন।',
    alreadyVerified: 'এই ফোন নম্বর আগেই যাচাই করা হয়েছে।',
    tooSoon: 'আরেকটি কোড চাওয়ার আগে ৩০ সেকেন্ড অপেক্ষা করুন।',
    smsNotConfigured: 'এসএমএস এখনো কনফিগার করা হয়নি। পরে আবার চেষ্টা করুন।',
    smsFailed: 'যাচাইকরণ এসএমএস পাঠানো যায়নি। এক মিনিট পর আবার চেষ্টা করুন।',
    invalidCode: 'যাচাইকরণ কোড ভুল অথবা মেয়াদ শেষ।',
    tooManyAttempts: 'অনেকবার চেষ্টা হয়েছে। নতুন কোড চান।',
    codeSent: 'যাচাইকরণ কোড পাঠানো হয়েছে',
    smsBody: 'আপনার Rentencil যাচাইকরণ কোড {code}। এটি ১০ মিনিটে শেষ হবে।',
  },
  'ur-Latn': {
    noPhone: 'Tasdeeqi code mangne se pehle profile mein phone number shamil karein.',
    invalidPhone: 'Durust phone number darj karein.',
    alreadyVerified: 'Yeh phone number pehle se tasdeeq shuda hai.',
    tooSoon: 'Naya code mangne se pehle 30 second intezar karein.',
    smsNotConfigured: 'SMS abhi configure nahi hai. Baad mein dobara koshish karein.',
    smsFailed: 'Tasdeeqi SMS nahi bheja ja saka. Ek minute baad dobara koshish karein.',
    invalidCode: 'Tasdeeqi code ghalat hai ya expire ho chuka hai.',
    tooManyAttempts: 'Bohat zyada koshishen. Naya code mangein.',
    codeSent: 'Tasdeeqi code bhej diya gaya',
    smsBody: 'Aap ka Rentencil tasdeeqi code {code} hai. Yeh 10 minute mein expire ho jayega.',
  },
};

export function resolveLanguage(acceptLanguage?: string | null, fallback?: string | null) {
  const candidates = [
    ...String(acceptLanguage || '')
      .split(',')
      .map((part) => part.split(';')[0].trim())
      .filter(Boolean),
    String(fallback || '').trim(),
    'en',
  ];
  for (const candidate of candidates) {
    if (MESSAGES[candidate]) return candidate;
    const lower = candidate.toLowerCase();
    if (lower === 'ur-latn' || lower === 'ur-latin') return 'ur-Latn';
    const base = candidate.split('-')[0];
    if (MESSAGES[base]) return base;
  }
  return 'en';
}

export function phoneMessage(language: string, key: PhoneMessageKey, vars?: { code?: string }) {
  const table = MESSAGES[language] || MESSAGES.en;
  const text = table[key] || MESSAGES.en[key];
  return vars?.code ? text.replaceAll('{code}', vars.code) : text;
}
