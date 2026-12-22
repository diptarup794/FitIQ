# Demo users - FitIQ photo pipeline vs ground truth

Estimated / true (cm). Photos are synthetic renders; ground truth is the source ANSUR II body.

| User | Views (quality gate) | Model | Chest | Waist | Hip | Shoulder | Inseam |
|---|---|---|---|---|---|---|---|
| Ananya Gupta | front:ok(front) side:ok(side) back:ok(front) angle45:ok(angle45) | photo_fs | 90.8 / 90.2 | 78.6 / 75.8 | 95.6 / 94.9 | 37.0 / 33.9 | 79.4 / 80.8 |
| Arjun Mehta | front:ok(front) side:ok(side) back:ok(front) angle45:ok(front) | photo_fs | 104.6 / 104.5 | 83.3 / 87.8 | 97.6 / 102.1 | 42.4 / 42.1 | 87.3 / 85.8 |
| Fatima Shaikh | front:ok(front) side:ok(side) back:ok(front) angle45:ok(front) | photo_fs | 98.0 / 104.3 | 90.3 / 92.4 | 101.4 / 103.2 | 36.1 / 36.3 | 75.5 / 74.5 |
| Ishita Chatterjee | front:ok(front) side:ok(side) back:ok(front) angle45:ok(front) | photo_fs | 91.5 / 95.5 | 81.5 / 82.2 | 97.4 / 98.9 | 36.1 / 35.4 | 75.8 / 76.8 |
| Kabir Malhotra | front:ok(front) side:ok(side) back:ok(front) angle45:ok(front) | photo_fs | 99.0 / 99.6 | 83.5 / 85.9 | 96.5 / 98.2 | 43.4 / 42.7 | 90.9 / 91.7 |
| Neha Kulkarni | front:ok(front) side:ok(side) back:ok(front) angle45:ok(front) | photo_fs | 85.5 / 84.1 | 72.6 / 69.4 | 95.7 / 94.7 | 37.3 / 36.6 | 80.3 / 79.4 |
| Siddharth Bose | front:ok(front) side:ok(side) back:ok(front) angle45:ok(front) | photo_fs | 94.0 / 91.8 | 79.1 / 78.0 | 87.8 / 89.3 | 40.8 / 39.6 | 83.7 / 84.1 |
| Vikram Rao | front:ok(front) side:ok(side) back:ok(front) angle45:ok(front) | photo_fs | 112.3 / 109.8 | 92.8 / 104.2 | 107.5 / 109.3 | 41.5 / 42.3 | 79.7 / 79.8 |

Mean absolute error (cm): {'chest': np.float64(2.21), 'waist': np.float64(3.53), 'hip': np.float64(1.81), 'shoulder': np.float64(0.96), 'inseam': np.float64(0.89)}
