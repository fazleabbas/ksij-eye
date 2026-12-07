<?php
declare(strict_types=1);

namespace App\Services;

use App\Core\Http\HttpException;

/**
 * The fiscal (EFD) receipt file, in the text format the EFD service reads from C:\dpool\in
 * (stuffs/efd/EFD_Integration_Guide.pdf):
 *
 *     R_NAM"Cash Client"
 *     R_TIN"999999999"
 *     R_VRN""
 *     R_TRP"Consultation"1*20000V1
 *     R_PM1 20000.00
 *     R_TXT"Receipt RCP-20261207-001"
 *
 * The lines must add up to R_PM1 exactly, so a discount is spread over the lines (whole
 * shillings where the amounts are whole) rather than sent as a separate line.
 */
final class EfdService
{
    /** Patients have no TIN: the guide's cash-client TIN. */
    public const TIN = '999999999';

    /**
     * Tax code on every line. The guide's table gives V1 = Exempt, V2 = Taxable, V4 = Zero rated
     * (its sample file has V1/V2 the other way round; the table matches the clinic's existing
     * fis EFD export). Health services and medicines are VAT-exempt.
     */
    public const TAX_CODE = 'V1';

    private const NAME_MAX = 40;
    private const ITEM_MAX = 40;
    private const TXT_MAX = 30;
    private const FALLBACK_NAME = 'Cash Client';

    /**
     * @param list<array{description: string, quantity: float, line_total: float, unit_price: float}> $items
     * @return array{content: string, total: string, lines: list<array{name: string, qty: string, price: string}>}
     */
    public static function build(string $customer, array $items, float $amountPaid, string $receiptNo): array
    {
        $lines = self::lines($items, self::cents($amountPaid));
        $out = [
            'R_NAM"' . (self::clean($customer, 'A-Za-z0-9 ', self::NAME_MAX) ?: self::FALLBACK_NAME) . '"',
            'R_TIN"' . self::TIN . '"',
            'R_VRN""',
        ];
        foreach ($lines as $line) {
            $out[] = 'R_TRP"' . $line['name'] . '"' . $line['qty'] . '*' . $line['price'] . self::TAX_CODE;
        }
        $total = number_format($amountPaid, 2, '.', '');
        $out[] = 'R_PM1 ' . $total;
        $out[] = 'R_TXT"' . self::clean("Receipt $receiptNo", 'A-Za-z0-9 \-', self::TXT_MAX) . '"';
        $out[] = 'R_TXT"' . 'Thank you' . '"';
        return ['content' => implode("\r\n", $out) . "\r\n", 'total' => $total, 'lines' => $lines];
    }

    /** One name per file, never reused: the EFD service needs each file name to be new. */
    public static function fileName(string $receiptNo, int $attempt): string
    {
        return 'KSI-' . preg_replace('/[^A-Za-z0-9-]/', '', $receiptNo) . '-' . $attempt . '.txt';
    }

    /**
     * The receipt's lines as quantity × price, their amounts brought down by any discount so
     * that they add up to what was paid.
     */
    private static function lines(array $items, int $paid): array
    {
        $priced = [];
        foreach ($items as $item) {
            $cents = self::cents((float) $item['line_total']);
            if ($cents > 0) {
                $priced[] = ['item' => $item, 'cents' => $cents];
            }
        }
        $gross = array_sum(array_column($priced, 'cents'));
        $discount = $gross - $paid;
        if ($priced === [] || $paid <= 0 || $discount < 0) {
            throw HttpException::conflict('efd_mismatch', 'The receipt lines do not add up to the amount paid, so it cannot go to the EFD.');
        }

        // Spread the discount in proportion to each line (largest remainders first), in whole
        // shillings when everything is in whole shillings.
        $unit = ($discount % 100 === 0 && array_reduce($priced, static fn (bool $ok, array $p) => $ok && $p['cents'] % 100 === 0, true)) ? 100 : 1;
        $units = intdiv($discount, $unit);
        $shares = [];
        $remainders = [];
        $given = 0;
        foreach ($priced as $i => $p) {
            $exact = $units * $p['cents'] / $gross;
            $shares[$i] = (int) floor($exact);
            $remainders[$i] = $exact - $shares[$i];
            $given += $shares[$i];
        }
        arsort($remainders);
        foreach (array_keys($remainders) as $i) {
            if ($given >= $units) {
                break;
            }
            $shares[$i]++;
            $given++;
        }

        $lines = [];
        foreach ($priced as $i => $p) {
            $amount = $p['cents'] - $shares[$i] * $unit;
            if ($amount <= 0) {
                continue;
            }
            $qty = (float) $p['item']['quantity'];
            $qtyCents = self::cents($qty);
            $name = self::clean((string) $p['item']['description'], 'A-Za-z0-9 .,\/()&+%:\-', self::ITEM_MAX) ?: 'Service';
            // Keep "2 × price" when the amount still divides evenly by a whole quantity.
            if ($qtyCents % 100 === 0 && $qtyCents > 0 && $amount % intdiv($qtyCents, 100) === 0) {
                $n = intdiv($qtyCents, 100);
                $lines[] = ['name' => $name, 'qty' => (string) $n, 'price' => self::money(intdiv($amount, $n))];
            } else {
                $lines[] = ['name' => $name, 'qty' => '1', 'price' => self::money($amount)];
            }
        }

        $sum = 0;
        foreach ($lines as $line) {
            $sum += (int) $line['qty'] * self::cents((float) $line['price']);
        }
        if ($sum !== $paid) {
            throw HttpException::conflict('efd_mismatch', 'The receipt lines do not add up to the amount paid, so it cannot go to the EFD.');
        }
        return $lines;
    }

    private static function cents(float $amount): int
    {
        return (int) round($amount * 100);
    }

    /** Whole amounts as in the guide's sample (1000); otherwise two decimals (1000.50). */
    private static function money(int $cents): string
    {
        return $cents % 100 === 0 ? (string) intdiv($cents, 100) : number_format($cents / 100, 2, '.', '');
    }

    /** Plain ASCII without quotes or other special characters, as the EFD accepts. */
    private static function clean(string $text, string $allowed, int $max): string
    {
        if (class_exists(\Normalizer::class)) {
            $text = preg_replace('/\p{Mn}+/u', '', (string) \Normalizer::normalize($text, \Normalizer::FORM_D)) ?? '';
        } else {
            $text = strtr($text, [
                'á' => 'a', 'à' => 'a', 'â' => 'a', 'ä' => 'a', 'ã' => 'a', 'é' => 'e', 'è' => 'e', 'ê' => 'e', 'ë' => 'e',
                'í' => 'i', 'ì' => 'i', 'î' => 'i', 'ï' => 'i', 'ó' => 'o', 'ò' => 'o', 'ô' => 'o', 'ö' => 'o', 'õ' => 'o',
                'ú' => 'u', 'ù' => 'u', 'û' => 'u', 'ü' => 'u', 'ñ' => 'n', 'ç' => 'c',
                'Á' => 'A', 'À' => 'A', 'Â' => 'A', 'Ä' => 'A', 'É' => 'E', 'È' => 'E', 'Ê' => 'E', 'Ë' => 'E', 'Í' => 'I',
                'Ó' => 'O', 'Ö' => 'O', 'Ú' => 'U', 'Ü' => 'U', 'Ñ' => 'N', 'Ç' => 'C',
            ]);
        }
        $text = preg_replace("/[^$allowed]+/", ' ', $text) ?? '';
        $text = trim((string) preg_replace('/ {2,}/', ' ', $text));
        return rtrim(substr($text, 0, $max));
    }
}
