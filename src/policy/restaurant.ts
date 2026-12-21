/** Closed restaurants must never take orders (dataset is_open === false). */
export function canTakeOrders(restaurant: { is_open: boolean }): boolean {
  return restaurant.is_open === true;
}
