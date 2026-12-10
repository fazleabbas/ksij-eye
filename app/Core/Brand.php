<?php
declare(strict_types=1);

namespace App\Core;

/**
 * The clinic's name as screens and printouts show it. Defaults are the KSI Eye Centre's; another
 * install (a demo, say) overrides them with a 'brand' block in its private config:
 *
 *   'brand' => ['name' => 'Demo Eye Hospital', 'short' => 'Eye HMS', 'mark' => 'EYE',
 *               'address' => 'Dar es Salaam, Tanzania', 'images' => false,
 *               'file_prefix' => 'HMS'],
 *
 * 'images' => false drops the KSI logo, icons and building photo for a plain text mark.
 */
final class Brand
{
    private const DEFAULTS = [
        'name' => 'KSI Charitable Eye Centre',
        'short' => 'KSICEC HMS',
        'mark' => 'KSI',
        'address' => 'Dar es Salaam, Tanzania',
        'images' => true,
        'file_prefix' => 'KSI',
    ];

    public static function all(): array
    {
        $brand = Config::get('brand', []);
        return array_replace(self::DEFAULTS, is_array($brand) ? $brand : []);
    }

    public static function get(string $key): mixed
    {
        return self::all()[$key];
    }

    /** A filename-safe prefix for exported files. */
    public static function filePrefix(): string
    {
        return trim((string) preg_replace('/[^A-Za-z0-9]+/', '-', (string) self::get('file_prefix')), '-') ?: 'HMS';
    }
}
