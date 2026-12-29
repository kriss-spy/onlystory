// Shared by the release builder and the original issue #32 ZIP importer.
const corrections: Record<string, string> = {
  '13170:18':
    '[log]Все толкования законов в этом произведении вымышлены#nи не имеют отношения к действующему законодательству.[/log]',
  '13430:290': '[log=호시노]Вперёд,[wa:1500] Абидос![/log]',
  '31140:53': 'Н-нет! Тебе показалось! Всё совсем не так! Совсем не так!!',
  '51110:12': 'В прошлый раз вышла ма-а-аленькая накладка!',
};

export function correctedRussianRow(
  group: string,
  row: string,
  value: string,
): string {
  return (
    corrections[group + ':' + row] ??
    value.replaceAll('Таканаши Хошино', 'Таканаси Хошино')
  );
}
