"use client";

import React from 'react';
import { useLocale } from 'next-intl';
import type { WorkshopTicketPayment } from './printable/WorkshopTicket';
import Image from 'next/image';

type PrintButtonProps = {
    payment: WorkshopTicketPayment;
    amountOwedByParticipant: number;
    variant?: "icon" | "button";
    label?: string;
    className?: string;
};

const PrintWorkshopTicketButton = ({
  payment,
  amountOwedByParticipant,
  variant = "icon",
  label,
  className = "",
}: PrintButtonProps) => {
  const locale = useLocale();
  const isAr = locale === "ar";

  const handlePrint = async () => {
    const printWindow = window.open('', '_blank', 'width=800,height=600');
    if (!printWindow) return;

    const [{ default: ReactDOMServer }, { WorkshopTicket }] = await Promise.all([
      import('react-dom/server'),
      import('./printable/WorkshopTicket'),
    ]);

    const printContent = ReactDOMServer.renderToString(
      <WorkshopTicket 
        payment={payment} 
        amountOwedByParticipant={amountOwedByParticipant}
        locale={locale}
      />
    );

    if (!printWindow.closed) {
      printWindow.document.write(`
        <!DOCTYPE html>
        <html dir="${isAr ? 'rtl' : 'ltr'}" lang="${locale}">
          <head>
            <meta charset="utf-8">
            <base href="${window.location.origin}/">
            <title>${
              payment.isCcp
                ? isAr
                  ? "طباعة وصل CCP للدورة"
                  : "Reçu CCP Atelier"
                : `${isAr ? "طباعة وصل الورشة" : "Reçu Atelier"} ${payment.voucherDisplay ? `- ${payment.voucherDisplay}` : `#BON ${payment.id}`}`
            }</title>
            <script src="https://cdn.tailwindcss.com"></script>
            <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
            <link href="https://fonts.googleapis.com/css2?family=Tajawal:wght@400;500;700;900&display=swap" rel="stylesheet">
            <style>
              /* The currency symbol "د.ج" must share the Arabic typeface and weight of the
                 surrounding text. The default font-mono stack has no Arabic coverage, so
                 in RTL Tajawal comes first and the digits and the symbol share one typeface. */
              .font-mono {
                font-family: ${isAr
                  ? "'Tajawal', sans-serif !important"
                  : "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', 'Courier New', monospace !important"};
              }
            </style>
            <style>
              @page {
                size: 80mm auto;
                margin: 0;
              }
              body {
                margin: 0;
                padding: 0;
                -webkit-print-color-adjust: exact !important;
                print-color-adjust: exact !important;
              }
              img {
                -webkit-print-color-adjust: exact !important;
                print-color-adjust: exact !important;
                image-rendering: crisp-edges !important;
                display: inline-block !important;
              }
            </style>
          </head>
          <body class="flex justify-center p-1 m-0">
            ${printContent}
            <script>
              function triggerPrint() {
                var imgs = Array.prototype.slice.call(document.images || []);
                var imgPromises = imgs.map(function(img) {
                  if (img.complete && img.naturalWidth > 0) {
                    return typeof img.decode === 'function' ? img.decode().catch(function(){}) : Promise.resolve();
                  }
                  return new Promise(function(resolve) {
                    img.addEventListener('load', resolve, { once: true });
                    img.addEventListener('error', resolve, { once: true });
                  });
                });
                var fontReady = (document.fonts && document.fonts.ready) ? document.fonts.ready.catch(function(){}) : Promise.resolve();
                Promise.all(imgPromises.concat([fontReady])).then(function() {
                  setTimeout(function() {
                    window.focus();
                    window.print();
                    setTimeout(function() { window.close(); }, 500);
                  }, 150);
                });
              }
              if (document.readyState === 'complete') {
                triggerPrint();
              } else {
                window.addEventListener('load', triggerPrint);
              }
            </script>
          </body>
        </html>
      `);
      
      printWindow.document.close();
    }
  };

  if (variant === "button") {
    return (
      <button
        type="button"
        onClick={handlePrint}
        className={`inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-bold rounded-lg bg-primary text-white hover:bg-primary/90 shadow-xs transition-colors cursor-pointer ${className}`}
        title={isAr ? "طباعة الوصل" : "Imprimer le reçu"}
      >
        <Image src="/print.png" alt={isAr ? "طباعة" : "Imprimer"} width={15} height={15} className="brightness-0 invert" />
        <span>{label || (payment.isCcp ? (isAr ? "طباعة وصل CCP" : "Imprimer reçu CCP") : (isAr ? "طباعة الوصل" : "Imprimer le reçu"))}</span>
      </button>
    );
  }

  return (
    <div>
      <button 
        type="button"
        onClick={handlePrint} 
        className={`w-7 h-7 flex items-center justify-center rounded-full bg-gray-200 hover:bg-gray-300 transition-colors cursor-pointer ${className}`}
        title={isAr ? "طباعة الوصل" : "Imprimer le reçu"}
      >
        <Image src="/print.png" alt={isAr ? "طباعة" : "Imprimer"} width={14} height={14} />
      </button>
    </div>
  );
};

export default PrintWorkshopTicketButton;
