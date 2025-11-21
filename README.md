# Intrusion Detection System — ML Assignment

This repository contains a Jupyter notebook and supporting files for an intrusion-detection machine learning assignment. It trains a Random Forest classifier on the provided dataset and saves predictions and model artifacts.

**Project structure**

- `instusion detection.ipynb`: Main notebook (preprocessing, training, evaluation, save outputs).
- `unzipped/Train_data.csv`, `unzipped/Test_data.csv`: Dataset files (unzipped).
- `ids_rf_model.joblib`, `label_encoder.joblib`, `ids_predictions.csv`: Example outputs / saved model and predictions.
- `IDS_Outputs/`: Folder where notebook copies outputs (predictions, model, encoder).

**Prerequisites**

- Python 3.8+ (recommended). Use a virtual environment.
- pip
- Jupyter (or VS Code with the Jupyter extension)

Recommended Python packages:

```
numpy
pandas
scikit-learn
matplotlib
joblib
```

You can install them via pip (PowerShell):

```powershell
# create and activate venv (Windows PowerShell)
python -m venv .venv
.\.venv\Scripts\Activate.ps1; 

# install dependencies
python -m pip install -U pip
python -m pip install numpy pandas scikit-learn matplotlib joblib
# optional: IDE type stubs for better completion
python -m pip install scikit-learn-stubs
```

**Run the notebook**

1. Open `instusion detection.ipynb` in Jupyter or VS Code.
2. Select the Python interpreter that points to your virtual environment (the same one where you installed the packages).
3. Run cells top-to-bottom. The notebook will train models and save outputs to `IDS_Outputs/`.

**Outputs produced by the notebook**

- `ids_predictions.csv` — predictions on the test set.
- `ids_rf_model.joblib` — serialized Random Forest pipeline.
- `label_encoder.joblib` — label encoder used to map class indices back to labels.

**Troubleshooting — VS Code / Pylance import warnings**

- If you see "Import 'sklearn.impute' could not be resolved": ensure VS Code is using the same Python interpreter where `scikit-learn` is installed.
  - Command Palette -> `Python: Select Interpreter` -> choose the environment.
  - Restart VS Code or reload the window after switching interpreter.
- If the linter still flags imports but the notebook runs fine, install the type stubs:

```powershell
python -m pip install scikit-learn-stubs
```

- To verify scikit-learn is available in the selected interpreter:

```powershell
python -c "import sklearn; print(sklearn.__version__)"
```

**Notes & next steps**

- The notebook aligns test features to training columns, imputes missing values, encodes categorical features, and fits a `RandomForestClassifier` inside a `Pipeline`.
- If you'd like, I can add a `requirements.txt`, fix minor typos in the notebook filename, or add a small script to run inference from the saved model. Tell me which you'd prefer.

---
Created: README for quick setup and troubleshooting.
